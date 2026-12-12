import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readlink, realpath } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import { joinWslUncGitPath } from '../../../../../shared/file-access/wsl-paths'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import { gitExecFileAsync } from '../../../../git/command-runner/git-exec-file'
import { extractExecError } from '../../../../git/command-runner/process-capture/exec-error'

const CAPTURE_TIMEOUT_MS = 20_000
const MAX_FILE_BYTES = 16 * 1024 * 1024
const MAX_TOTAL_BYTES = 64 * 1024 * 1024
const MAX_LISTED_PATHS = 50

const WorktreeContentSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('file'),
      executable: z.boolean(),
      size: z.number(),
      mtimeMs: z.number(),
      ctimeMs: z.number(),
      sha256: z.string().optional()
    }),
    z.object({ kind: z.literal('link'), target: z.string() }),
    z.object({ kind: z.literal('unread') })
  ])
)

const WorktreeEntrySchema = lazyZodSchema(() =>
  z.object({
    path: z.string(),
    /** Porcelain v2 `XY`, `??` for untracked, `XY?` when removed from the index but still on disk. */
    status: z.string(),
    index: z.string().optional(),
    nestedHead: z.string().optional(),
    content: WorktreeContentSchema.optional()
  })
)

// A list, not a record keyed by path: a file named `__proto__` would vanish from a record.
export const WorktreeSnapshotSchema = lazyZodSchema(() =>
  z.object({ head: z.string(), entries: z.array(WorktreeEntrySchema) })
)

type WorktreeContent = z.infer<typeof WorktreeContentSchema>
type WorktreeEntry = z.infer<typeof WorktreeEntrySchema>
export type WorktreeSnapshot = z.infer<typeof WorktreeSnapshotSchema>

type Capture = { entries: WorktreeEntry[]; bytesLeft: number; signal: AbortSignal }
type Change = Pick<WorktreeEntry, 'path' | 'status' | 'index'> & {
  nested: boolean
  differsOnDisk: boolean
}

/** Null when Git confirms `cwd` is outside a worktree; throws when the state could not be read. */
export async function captureWorktreeSnapshot(cwd: string): Promise<WorktreeSnapshot | null> {
  const capture: Capture = {
    entries: [],
    bytesLeft: MAX_TOTAL_BYTES,
    signal: AbortSignal.timeout(CAPTURE_TIMEOUT_MS)
  }
  const root = await findRepositoryRoot(cwd, capture.signal)
  return root === null
    ? null
    : { head: await captureRepository(root, '', capture), entries: capture.entries }
}

async function findRepositoryRoot(cwd: string, signal: AbortSignal): Promise<string | null> {
  let stdout: string
  try {
    stdout = await readGit(['rev-parse', '--is-inside-work-tree', '--show-cdup'], cwd, signal)
  } catch (error) {
    // A broken `.git` pointer says "not a git repository: <path>" and stays an error.
    if (/not a git repository \(or any/.test(extractExecError(error).stderr)) {
      return null
    }
    throw error
  }
  // `--show-cdup` prints only `../` steps, so a root with odd whitespace or a WSL share stays exact.
  const [inside, cdup] = stdout.split('\n')
  if (inside !== 'true') {
    return null
  }
  return cdup ? path.join(await realpath(cwd), cdup) : cwd
}

async function captureRepository(root: string, prefix: string, capture: Capture): Promise<string> {
  const { head, changes } = parseStatus(
    await readGit(
      [
        'status',
        '--porcelain=v2',
        '--branch',
        '-z',
        '--untracked-files=all',
        '--no-renames',
        '--ignore-submodules=none',
        '--no-ahead-behind'
      ],
      root,
      capture.signal
    )
  )
  for (const { nested, differsOnDisk, ...change } of changes) {
    capture.signal.throwIfAborted()
    const absolute = joinWslUncGitPath(root, change.path) ?? path.join(root, change.path)
    const entry: WorktreeEntry = { ...change, path: `${prefix}${change.path}` }
    capture.entries.push(entry)
    if (nested) {
      entry.nestedHead = await captureNestedRepository(absolute, entry.path, capture)
    } else if (differsOnDisk) {
      entry.content = await readContent(absolute, capture)
    }
  }
  return head
}

async function captureNestedRepository(
  root: string,
  entryPath: string,
  capture: Capture
): Promise<string> {
  if ((await findRepositoryRoot(root, capture.signal)) !== root) {
    throw new Error(`The nested repository ${entryPath} could not be read.`)
  }
  return captureRepository(root, entryPath.endsWith('/') ? entryPath : `${entryPath}/`, capture)
}

// `1 XY sub mH mI mW hH hI path` and `u XY sub m1 m2 m3 mW h1 h2 h3 path`; see git-status(1).
const TRACKED = /^1 (..) (....) \d+ (\d+) (\d+) \S+ (\S+) (.*)$/s
const UNMERGED = /^u (..) (....) (\d+ \d+ \d+) (\d+) (\S+ \S+ \S+) (.*)$/s

function parseStatus(stdout: string): { head: string; changes: Change[] } {
  let oid = ''
  let ref = ''
  const changes = new Map<string, Change>()
  for (const record of stdout.split('\0')) {
    if (record === '' || record.startsWith('# ')) {
      oid = /^# branch\.oid (.*)$/.exec(record)?.[1] ?? oid
      ref = /^# branch\.head (.*)$/.exec(record)?.[1] ?? ref
      continue
    }
    if (record.startsWith('? ')) {
      const file = record.slice(2)
      const tracked = changes.get(file)
      changes.set(file, {
        path: file,
        status: tracked ? `${tracked.status}?` : '??',
        index: tracked?.index,
        nested: file.endsWith('/'),
        differsOnDisk: true
      })
      continue
    }
    const fields = TRACKED.exec(record) ?? UNMERGED.exec(record)
    if (!fields) {
      throw new Error('Git status printed a record Orca does not know.')
    }
    const [, status, submodule, indexMode, diskMode, indexBlob, file] = fields
    changes.set(file, {
      path: file,
      status,
      index: `${indexMode} ${indexBlob}`,
      nested: /^S.*[CMU]/.test(submodule),
      differsOnDisk: status[1] !== '.' && diskMode !== '000000'
    })
  }
  return { head: `${ref} ${oid}`, changes: [...changes.values()] }
}

async function readContent(file: string, capture: Capture): Promise<WorktreeContent> {
  try {
    const stat = await lstat(file)
    if (stat.isSymbolicLink()) {
      return { kind: 'link', target: await readlink(file) }
    }
    if (!stat.isFile()) {
      return { kind: 'unread' }
    }
    const { size, mtimeMs, ctimeMs } = stat
    const content = {
      kind: 'file' as const,
      executable: (stat.mode & 0o111) !== 0,
      size,
      mtimeMs,
      ctimeMs
    }
    if (size > MAX_FILE_BYTES || size > capture.bytesLeft) {
      return content
    }
    capture.bytesLeft -= size
    const sha256 = await hashFile(file, size, capture.signal)
    return sha256 === null ? { kind: 'unread' } : { ...content, sha256 }
  } catch {
    return { kind: 'unread' }
  }
}

/** Null when the file is not `size` bytes long by the time it is read. */
export async function hashFile(
  file: string,
  size: number,
  signal: AbortSignal
): Promise<string | null> {
  const hash = createHash('sha256')
  let read = 0
  // `end` is inclusive: one byte past `size` shows growth, and a growing file is never followed.
  for await (const chunk of createReadStream(file, { end: size, signal })) {
    read += chunk.length
    hash.update(chunk)
  }
  return read === size ? hash.digest('hex') : null
}

async function readGit(args: string[], cwd: string, signal: AbortSignal): Promise<string> {
  const { stdout } = await gitExecFileAsync(args, { cwd, signal, optionalLocksDisabled: true })
  return stdout
}

export type WorktreeViolation = {
  headChanged: boolean
  baselineHead: string
  currentHead: string
  added: string[]
  modified: string[]
  deleted: string[]
  omittedPaths?: number
}

type WorktreeComparison = {
  violation: WorktreeViolation | null
  unverified: string[]
}

export function compareWorktreeSnapshots(
  baseline: WorktreeSnapshot,
  current: WorktreeSnapshot
): WorktreeComparison {
  const headChanged = baseline.head !== current.head
  const before = new Map(baseline.entries.map((entry) => [entry.path, entry]))
  const after = new Map(current.entries.map((entry) => [entry.path, entry]))
  const changed: Record<'added' | 'modified' | 'deleted', string[]> = {
    added: [],
    modified: [],
    deleted: []
  }
  const unverified: string[] = []
  for (const file of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const change = compareEntry(before.get(file), after.get(file), headChanged)
    if (change === 'unverified') {
      unverified.push(file)
    } else if (change) {
      changed[change].push(file)
    }
  }
  const { added, modified, deleted } = changed
  if (!headChanged && added.length + modified.length + deleted.length === 0) {
    return { violation: null, unverified }
  }
  const omittedPaths = [added, modified, deleted].reduce(
    (count, files) => count + Math.max(0, files.length - MAX_LISTED_PATHS),
    0
  )
  return {
    violation: {
      headChanged,
      baselineHead: baseline.head,
      currentHead: current.head,
      added: added.slice(0, MAX_LISTED_PATHS),
      modified: modified.slice(0, MAX_LISTED_PATHS),
      deleted: deleted.slice(0, MAX_LISTED_PATHS),
      ...(omittedPaths > 0 ? { omittedPaths } : {})
    },
    unverified
  }
}

function compareEntry(
  before: WorktreeEntry | undefined,
  after: WorktreeEntry | undefined,
  headChanged: boolean
): 'added' | 'modified' | 'deleted' | 'unverified' | null {
  if (!after) {
    // A commit also makes an untracked file leave the status.
    return before?.status === '??' && !headChanged ? 'deleted' : 'modified'
  }
  if (!before) {
    return isGone(after) ? 'deleted' : /^(\?\?|A.|\.A)$/.test(after.status) ? 'added' : 'modified'
  }
  if (
    before.status !== after.status ||
    before.index !== after.index ||
    before.nestedHead !== after.nestedHead
  ) {
    return isGone(after) && !isGone(before) ? 'deleted' : 'modified'
  }
  const content = compareContent(before.content, after.content)
  return content === 'same' ? null : content === 'changed' ? 'modified' : 'unverified'
}

function isGone({ status }: WorktreeEntry): boolean {
  return /^(D.|.D)$/.test(status)
}

function compareContent(
  before: WorktreeContent | undefined,
  after: WorktreeContent | undefined
): 'same' | 'changed' | 'unknown' {
  if (!before || !after) {
    return before === after ? 'same' : 'changed'
  }
  if (before.kind === 'unread' || after.kind === 'unread') {
    return 'unknown'
  }
  if (before.kind === 'link' || after.kind === 'link') {
    return before.kind === 'link' && after.kind === 'link' && before.target === after.target
      ? 'same'
      : 'changed'
  }
  if (before.size !== after.size || before.executable !== after.executable) {
    return 'changed'
  }
  if (before.sha256 !== undefined && after.sha256 !== undefined) {
    return before.sha256 === after.sha256 ? 'same' : 'changed'
  }
  return before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs ? 'same' : 'unknown'
}
