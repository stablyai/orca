import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import {
  buildCheckpointEnv,
  CHECKPOINT_INDEX_CONFIG,
  checkpointLongPathsArgs,
  NO_UNTRACKED_CACHE,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import { readLook, lookDiffersFromHead, type CaptureLook } from './git-checkpoint-capture-look'
import {
  disableLfsFilterConfigArgs,
  isGitAttributesPath,
  listLfsFilteredPaths
} from './git-checkpoint-lfs-filters'
import { resolveCleanHead } from './git-checkpoint-seed'
import { listUnopenedFolders } from './git-checkpoint-unread-files'

const LIST_MAX_BUFFER = 16 * 1024 * 1024

export type CaptureIndexMeta = {
  scope: string
  cwd: string
  tree: string
  fingerprint: string
}

export type CaptureIndexLocation = {
  scope: string
  cwd: string
  directory: string
}

export function parseCaptureIndexMeta(raw: string): CaptureIndexMeta | null {
  const parsed: unknown = JSON.parse(raw)
  if (typeof parsed !== 'object' || parsed === null) {
    return null
  }
  const scope = 'scope' in parsed ? parsed.scope : undefined
  const cwd = 'cwd' in parsed ? parsed.cwd : undefined
  const tree = 'tree' in parsed ? parsed.tree : undefined
  const fingerprint = 'fingerprint' in parsed ? parsed.fingerprint : undefined
  if (
    typeof scope !== 'string' ||
    typeof cwd !== 'string' ||
    typeof tree !== 'string' ||
    typeof fingerprint !== 'string'
  ) {
    return null
  }
  return { scope, cwd, tree, fingerprint }
}

export async function noLongerStaged(
  target: CheckpointGitTarget,
  topLevel: string,
  paths: readonly string[]
): Promise<Set<string> | undefined> {
  const stdin = paths.map((entry) => `./${entry}\0`).join('')
  const ignored = await runCheckpointGit(
    { ...target, cwd: topLevel },
    ['check-ignore', '--no-index', '-z', '--stdin'],
    { stdin, allowNonZeroExit: true, maxBuffer: Math.max(Buffer.byteLength(stdin) + 1024, 65_536) }
  )
  if (ignored.exitCode > 1) {
    return undefined
  }
  const ignoredPaths = new Set(
    ignored.stdout.split('\0').map((entry) => entry.replace(/^\.\//, ''))
  )
  const directories = new Set<string>()
  for (const entryPath of paths) {
    for (
      let end = entryPath.lastIndexOf('/');
      end > 0 && !directories.has(entryPath.slice(0, end));
      end = entryPath.lastIndexOf('/', end - 1)
    ) {
      directories.add(entryPath.slice(0, end))
    }
  }
  const repositories = new Set<string>()
  const queue = [...directories]
  const workers = Math.min(16, queue.length)
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (queue.length > 0 && !target.signal?.aborted) {
        const directory = queue.pop()
        if (!directory) {
          break
        }
        try {
          await stat(path.join(topLevel, directory, '.git'))
          repositories.add(directory)
        } catch {
          // Not a nested git repository.
        }
      }
    })
  )
  if (target.signal?.aborted) {
    return undefined
  }
  const insideRepo = (entryPath: string): boolean => {
    for (let end = entryPath.lastIndexOf('/'); end > 0; end = entryPath.lastIndexOf('/', end - 1)) {
      if (repositories.has(entryPath.slice(0, end))) {
        return true
      }
    }
    return false
  }
  return new Set(paths.filter((entryPath) => ignoredPaths.has(entryPath) || insideRepo(entryPath)))
}

/**
 * What `git status --porcelain=v2 -z` reports against the kept index; null when that alone rules the
 * index out. A file changed since the capture does, unless it may be an LFS file that Git merely reads
 * without its filter (`mayBeLfs`).
 */
function readKeptIndexChanges(
  stdout: string,
  prefix: string,
  mayBeLfs: boolean
): { head: string | undefined; added: string[]; worktreeDirty: string[] } | null {
  let head: string | undefined
  const added: string[] = []
  const worktreeDirty: string[] = []
  for (const record of stdout.split('\0')) {
    if (record === '') {
      continue
    }
    if (record.startsWith('# ')) {
      if (record.startsWith('# branch.oid ')) {
        head = record.slice(13)
      }
      continue
    }
    if (record.startsWith('? ')) {
      const entryPath = record.slice(2)
      if (entryPath.startsWith(prefix)) {
        if (!mayBeLfs) {
          return null
        }
        worktreeDirty.push(entryPath)
      }
      continue
    }
    const fields = record.split(' ')
    if (fields[0] !== '1' || fields.length < 9) {
      return null
    }
    const [, state = '', , , indexMode] = fields
    const entryPath = fields.slice(8).join(' ')
    if (!entryPath.startsWith(prefix)) {
      if (state[0] !== '.') {
        return null
      }
      continue
    }
    if (state[1] !== '.') {
      if (!mayBeLfs) {
        return null
      }
      worktreeDirty.push(entryPath)
    }
    // Treat staged deletions as a cache miss so validation never spans two distinct workspace states.
    if (state[0] === 'D') {
      return null
    }
    if (state[0] !== 'A') {
      continue
    }
    if (entryPath.includes('\uFFFD') || indexMode === '160000') {
      return null
    }
    added.push(entryPath)
  }
  return worktreeDirty.some((entryPath) => isGitAttributesPath(entryPath))
    ? null
    : { head, added, worktreeDirty }
}

export async function isCaptureIndexUnchanged(input: {
  target: CheckpointGitTarget
  location: CaptureIndexLocation
  readFingerprint: () => Promise<{ fingerprint: string; lfsFilters: string[] }>
  topLevel: string
  prefix: string
  head: string
  tree: string
  /** The folders Git could not open for the checkpoint that would be used again. */
  readUnopenedFolders: () => Promise<string[]>
  currentHead: string
  look: CaptureLook
}): Promise<boolean> {
  try {
    const meta = parseCaptureIndexMeta(
      await readFile(path.join(input.location.directory, 'meta.json'), 'utf8')
    )
    if (
      !meta ||
      meta.tree !== input.tree ||
      meta.scope !== input.location.scope ||
      meta.cwd !== input.location.cwd
    ) {
      return false
    }
    const { fingerprint, lfsFilters } = await input.readFingerprint()
    if (meta.fingerprint !== fingerprint) {
      return false
    }
    // As staging compares files, so its result can stand in for staging's own look.
    const gitArgs = [
      ...CHECKPOINT_INDEX_CONFIG,
      ...checkpointLongPathsArgs(),
      '-c',
      'core.autocrlf=false',
      '-c',
      'core.safecrlf=false',
      ...disableLfsFilterConfigArgs(lfsFilters)
    ]
    const env = buildCheckpointEnv({
      GIT_INDEX_FILE: path.join(input.location.directory, `index.${meta.tree}`),
      GIT_OPTIONAL_LOCKS: '0'
    })
    const status = await runCheckpointGit(
      input.target,
      [
        ...gitArgs,
        ...NO_UNTRACKED_CACHE,
        'status',
        '--porcelain=v2',
        '--branch',
        '-z',
        '--no-renames',
        '--untracked-files=all',
        '--ignore-submodules=dirty',
        '--',
        '.'
      ],
      { env, maxBuffer: LIST_MAX_BUFFER }
    )
    if (!status.stdout.endsWith('\0')) {
      return false
    }
    const unopened = await listUnopenedFolders({
      target: input.target,
      env,
      gitArgs,
      stderr: status.stderr
    })
    if (!status.stdout.includes(`# branch.oid ${input.currentHead}\0`)) {
      delete input.look.repository
    } else {
      const looked = readLook(status.stdout, input.prefix === '')
      input.look.dirty = looked && { ...looked, tree: meta.tree, unopenedFolders: unopened }
    }
    if (unopened.length > 0) {
      const known = new Set(await input.readUnopenedFolders())
      if (unopened.some((folder) => !known.has(folder))) {
        return false
      }
    }
    // A file as last captured, but not as in HEAD. Only the clean-tree check updates a changed submodule.
    if (
      lfsFilters.length === 0 &&
      /(?:^|\0)1 M\. N/.test(status.stdout) &&
      !/(?:^|\0)1 .. S/.test(status.stdout)
    ) {
      input.look.differsFromHead = true
    }
    const changes = readKeptIndexChanges(status.stdout, input.prefix, lfsFilters.length > 0)
    if (!changes) {
      return false
    }
    const { head, added, worktreeDirty } = changes
    const { look } = input
    const none = Promise.resolve(new Set<string>())
    const dropped = added.length ? noLongerStaged(input.target, input.topLevel, added) : none
    dropped.catch(() => {})
    if (worktreeDirty.length > 0) {
      const topTarget = { ...input.target, cwd: input.topLevel }
      // Side by side: the longer staging waits, the older the list it gets.
      if (look.dirty) {
        look.dirty.noLongerStaged = dropped
        look.dirty.lfsPaths = listLfsFilteredPaths(topTarget, worktreeDirty, lfsFilters, {
          cached: true,
          env
        })
        look.dirty.lfsPaths.catch(() => {})
      }
      if (!lookDiffersFromHead(status.stdout, new Set())) {
        look.clean = resolveCleanHead(input.target, look.config)
        look.clean.catch(() => {})
      }
      const lfsDirty = await listLfsFilteredPaths(topTarget, worktreeDirty, lfsFilters)
      if (worktreeDirty.some((entryPath) => !lfsDirty.has(entryPath))) {
        look.differsFromHead = lookDiffersFromHead(status.stdout, lfsDirty)
        return false
      }
    }
    return head === input.head && (await dropped)?.size === 0
  } catch {
    return false
  }
}

export async function attributesChangedBetweenTrees(input: {
  target: CheckpointGitTarget
  previousTree: string
  tree: string
  env: NodeJS.ProcessEnv
}): Promise<boolean> {
  const result = await runCheckpointGit(
    input.target,
    [
      'diff-tree',
      '-r',
      '-z',
      '--name-only',
      '--no-renames',
      input.previousTree,
      input.tree,
      '--',
      ':(top,glob)**/.gitattributes'
    ],
    { env: input.env }
  )
  return result.stdout.length > 0
}
