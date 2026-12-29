import { createHash } from 'node:crypto'
import { lstat, opendir } from 'node:fs/promises'
import path from 'node:path'
import {
  checkBlob,
  checkTreePaths,
  decodeGitBytes,
  directoryStamp,
  fileStamp,
  lstatIfPresent,
  MAX_BLOB_BYTES,
  MAX_FILES,
  MAX_TREE_BYTES,
  nulRecords,
  readRegularFile,
  refuse,
  workspacePath
} from './workspace-path-policy'

export type GitRead = (args: string[], stdin?: string) => Promise<Buffer>
type FileMode = '100644' | '100755'
export type TreeEntry = { path: string; mode: FileMode; oid: string }
type WorkEntry = TreeEntry & { sha256: string; size: number }

export type WorkspaceInventory = {
  index: readonly TreeEntry[]
  work: readonly WorkEntry[]
  untracked: readonly string[]
}

const indexExtensions = new Set(['TREE', 'REUC', 'UNTR', 'FSMN', 'EOIE', 'IEOT'])

function parseIndex(bytes: Buffer): TreeEntry[] {
  const end = bytes.length - 20
  if (end < 12 || bytes.toString('latin1', 0, 4) !== 'DIRC') {
    refuse('UNSUPPORTED_INDEX')
  }
  if (![2, 3].includes(bytes.readUInt32BE(4))) {
    refuse('UNSUPPORTED_INDEX_VERSION')
  }
  if (!createHash('sha1').update(bytes.subarray(0, end)).digest().equals(bytes.subarray(end))) {
    refuse('UNSUPPORTED_INDEX')
  }
  const count = bytes.readUInt32BE(8)
  if (count > MAX_FILES) {
    refuse('LIMIT_EXCEEDED')
  }
  const entries: TreeEntry[] = []
  let offset = 12
  for (let entry = 0; entry < count; entry++) {
    if (offset + 63 > end) {
      refuse('UNSUPPORTED_INDEX')
    }
    const mode = bytes.readUInt32BE(offset + 24).toString(8)
    const oid = bytes.toString('hex', offset + 40, offset + 60)
    const flags = bytes.readUInt16BE(offset + 60)
    if (mode === '40000' || mode === '160000') {
      refuse('UNSUPPORTED_SUBTREE')
    }
    const nameStart = offset + 62
    const nameEnd = bytes.indexOf(0, nameStart)
    const next = offset + Math.ceil((nameEnd + 1 - offset) / 8) * 8
    if (
      (mode !== '100644' && mode !== '100755') ||
      (flags & 0xf000) !== 0 ||
      nameEnd <= nameStart ||
      (flags & 0xfff) !== Math.min(0xfff, nameEnd - nameStart) ||
      next > end ||
      bytes.subarray(nameEnd, next).some((byte) => byte !== 0) ||
      /^0+$/.test(oid)
    ) {
      refuse('UNSUPPORTED_INDEX')
    }
    entries.push({ path: workspacePath(bytes.subarray(nameStart, nameEnd)), mode, oid })
    offset = next
  }
  const seenExtensions = new Set<string>()
  while (offset < end) {
    const name = bytes.toString('latin1', offset, offset + 4)
    if (offset + 8 > end || !indexExtensions.has(name) || seenExtensions.has(name)) {
      refuse('UNSUPPORTED_INDEX')
    }
    seenExtensions.add(name)
    offset += 8 + bytes.readUInt32BE(offset + 4)
  }
  if (offset !== end) {
    refuse('UNSUPPORTED_INDEX')
  }
  checkTreePaths(entries.map((entry) => entry.path))
  return entries
}

export function indexRecords(entries: readonly TreeEntry[]): string {
  return entries.map((entry) => `${entry.mode} ${entry.oid} 0\t${entry.path}\0`).join('')
}

async function readHeadTree(git: GitRead, headOid: string): Promise<TreeEntry[]> {
  const entries: TreeEntry[] = []
  const trees = new Set<string>()
  const parents = new Set<string>()
  const output = await git(['ls-tree', '-rzt', '--full-tree', headOid])
  for (const record of nulRecords(output, MAX_FILES * 4)) {
    const tab = record.indexOf(9)
    const header = /^(100644|100755|040000|160000) (blob|tree|commit) ([0-9a-f]{40})$/.exec(
      record.toString('latin1', 0, tab)
    )
    if (tab === -1 || !header) {
      refuse('UNSUPPORTED_FILE')
    }
    const name = workspacePath(record.subarray(tab + 1), false)
    parents.add(path.posix.dirname(name))
    const [, mode, kind, oid] = header
    if (mode === '040000' && kind === 'tree' && !trees.has(name)) {
      trees.add(name)
    } else if ((mode === '100644' || mode === '100755') && kind === 'blob' && oid) {
      entries.push({ path: name, mode, oid })
    } else {
      refuse('UNSUPPORTED_SUBTREE')
    }
  }
  for (const dir of trees) {
    if (!parents.has(dir)) {
      refuse('UNSUPPORTED_SUBTREE')
    }
  }
  checkTreePaths(entries.map((entry) => entry.path))
  return entries
}

async function checkAttributes(git: GitRead, paths: Set<string>): Promise<Buffer[]> {
  if (paths.size === 0) {
    return []
  }
  const stdin = `${[...paths].join('\0')}\0`
  const attributeStates: Buffer[] = []
  for (const scope of [[], ['--cached']]) {
    const output = await git(['check-attr', ...scope, '--all', '-z', '--stdin'], stdin)
    const records = nulRecords(output, MAX_FILES * 12, { allowEmpty: true })
    if (records.length % 3 !== 0) {
      refuse('UNSUPPORTED_ATTRIBUTES')
    }
    for (let offset = 0; offset < records.length; offset += 3) {
      const name = decodeGitBytes(records[offset]!)
      const attribute = decodeGitBytes(records[offset + 1]!)
      if (
        !paths.has(name) ||
        !attribute ||
        /^(?:crlf|text|eol|ident|working-tree-encoding|filter|diff)$/.test(attribute)
      ) {
        refuse('UNSUPPORTED_ATTRIBUTES')
      }
    }
    attributeStates.push(output)
  }
  return attributeStates
}

type StageBlob = (oid: string, bytes: Buffer) => Promise<void>

async function checkIndexBlobs(
  git: GitRead,
  index: TreeEntry[],
  headBlobs: ReadonlySet<string>,
  stageBlob?: StageBlob,
  inspectIndexBlob?: StageBlob
): Promise<Map<string, string>> {
  const digests = new Map<string, string>()
  if (index.length === 0) {
    return digests
  }
  const oids = [...new Set(index.map((entry) => entry.oid))]
  const output = await git(['cat-file', '--batch-check'], `${oids.join('\n')}\n`)
  const sizes = new Map<string, number>()
  let offset = 0
  for (const oid of oids) {
    const end = output.indexOf(10, offset)
    const match = /^([0-9a-f]{40}) blob (0|[1-9][0-9]*)$/.exec(
      output.toString('latin1', offset, end)
    )
    if (end === -1 || !match || match[1] !== oid) {
      refuse('UNSUPPORTED_INDEX')
    }
    const size = Number(match[2])
    if (size > MAX_BLOB_BYTES) {
      refuse('LIMIT_EXCEEDED')
    }
    sizes.set(oid, size)
    offset = end + 1
  }
  if (offset !== output.length) {
    refuse('UNSUPPORTED_INDEX')
  }
  if (index.reduce((total, entry) => total + sizes.get(entry.oid)!, 0) > MAX_TREE_BYTES) {
    refuse('LIMIT_EXCEEDED')
  }
  for (let start = 0; start < oids.length;) {
    let bytes = 0
    let end = start
    while (end < oids.length && bytes + sizes.get(oids[end]!)! <= MAX_BLOB_BYTES) {
      bytes += sizes.get(oids[end]!)!
      end++
    }
    const batch = oids.slice(start, end)
    const blobs = await git(['cat-file', '--batch'], `${batch.join('\n')}\n`)
    let cursor = 0
    for (const oid of batch) {
      const size = sizes.get(oid)!
      const header = Buffer.from(`${oid} blob ${size}\n`)
      const body = cursor + header.length
      const blob = blobs.subarray(body, body + size)
      if (
        !blobs.subarray(cursor, body).equals(header) ||
        blobs[body + size] !== 10 ||
        createHash('sha1').update(`blob ${size}\0`).update(blob).digest('hex') !== oid
      ) {
        refuse('UNSUPPORTED_INDEX')
      }
      checkBlob(blob)
      digests.set(oid, createHash('sha256').update(blob).digest('hex'))
      await inspectIndexBlob?.(oid, blob)
      if (!headBlobs.has(oid)) {
        await stageBlob?.(oid, blob)
      }
      cursor = body + size + 1
    }
    if (cursor !== blobs.length) {
      refuse('UNSUPPORTED_INDEX')
    }
    start = end
  }
  return digests
}

function workDirectories(root: string, files: string[]) {
  const wanted = new Map<string, Set<string>>()
  for (const name of files) {
    let parent = root
    for (const part of name.split('/')) {
      let names = wanted.get(parent)
      if (!names) {
        names = new Set()
        wanted.set(parent, names)
      }
      names.add(part)
      parent = path.join(parent, part)
    }
  }
  const checked = new Map<string, Set<string>>()
  let scanned = 0
  return async (parent: string, name: string) => {
    let names = checked.get(parent)
    if (!names) {
      names = new Set()
      const directory = await opendir(parent)
      const required = wanted.get(parent)!
      for await (const entry of directory) {
        if (++scanned > MAX_FILES * 8) {
          refuse('LIMIT_EXCEEDED')
        }
        if (required.has(entry.name)) {
          names.add(entry.name)
        }
      }
      checked.set(parent, names)
    }
    if (!names.has(name)) {
      refuse('UNSUPPORTED_PATH')
    }
  }
}

async function inspectWorkFile(
  root: string,
  name: string,
  device: bigint,
  limit: number,
  checkSpelling: (parent: string, name: string) => Promise<void>
) {
  const parts = name.split('/')
  let current = root
  const parents = [[root, await directoryStamp(root, device)] as const]
  for (const part of parts.slice(0, -1)) {
    const child = path.join(current, part)
    if (!(await lstatIfPresent(child))) {
      return undefined
    }
    await checkSpelling(current, part)
    current = child
    parents.push([current, await directoryStamp(current, device)])
    if (
      (await lstatIfPresent(path.join(current, '.git'))) ||
      ((await lstatIfPresent(path.join(current, 'HEAD'))) &&
        (await lstatIfPresent(path.join(current, 'objects'))) &&
        (await lstatIfPresent(path.join(current, 'refs'))))
    ) {
      refuse('UNSUPPORTED_SUBTREE')
    }
  }
  const file = path.join(current, parts.at(-1)!)
  const info = await lstatIfPresent(file)
  if (!info) {
    return undefined
  }
  if (info.dev !== device) {
    refuse('UNSUPPORTED_PATH')
  }
  await checkSpelling(current, parts.at(-1)!)
  const bytes = await readRegularFile(file, info, limit)
  for (const [parent, expected] of parents) {
    if ((await directoryStamp(parent, device)) !== expected) {
      refuse('SOURCE_CHANGED')
    }
  }
  return { bytes, info, parents }
}

export async function readWorkspaceInventory(input: {
  root: string
  headOid: string
  processIndex: Buffer
  git: GitRead
  readUntracked: () => Promise<Buffer>
  signal?: AbortSignal
  stageBlob?: StageBlob
  inspectIndexBlob?: StageBlob
}): Promise<{ inventory: WorkspaceInventory; digest: string }> {
  const { root, git, signal } = input
  const index = parseIndex(input.processIndex)
  const observedIndex = await git(['ls-files', '--full-name', '-v', '--stage', '-z'])
  const expectedIndex = Buffer.from(
    index.map((entry) => `H ${entry.mode} ${entry.oid} 0\t${entry.path}\0`).join('')
  )
  if (!observedIndex.equals(expectedIndex)) {
    refuse('SOURCE_CHANGED')
  }
  const head = await readHeadTree(git, input.headOid)
  const untracked = nulRecords(await input.readUntracked()).map((name) => workspacePath(name))
  const workPaths = [...index.map((entry) => entry.path), ...untracked]
  checkTreePaths(workPaths)

  const indexedOids = new Map(index.map((entry) => [entry.path, entry.oid]))
  if (
    head.some(
      (entry) =>
        /(?:^|\/)\.gitattributes$/i.test(entry.path) && indexedOids.get(entry.path) !== entry.oid
    )
  ) {
    refuse('UNSUPPORTED_ATTRIBUTES')
  }
  const attributes = await checkAttributes(
    git,
    new Set([...head.map((entry) => entry.path), ...workPaths])
  )
  const digest = createHash('sha256')
  digest.update(input.processIndex).update(expectedIndex).update(indexRecords(head))
  for (const state of attributes) {
    digest.update(createHash('sha256').update(state).digest())
  }
  const headBlobs = new Set(head.map((entry) => entry.oid))
  const indexBlobs = await checkIndexBlobs(
    git,
    index,
    headBlobs,
    input.stageBlob,
    input.inspectIndexBlob
  )
  const newBlobs = new Map<string, string>()

  const untrackedSet = new Set(untracked)
  const work: WorkEntry[] = []
  const checkSpelling = workDirectories(root, workPaths)
  const checkedRuleDirs = new Set<string>()
  const device = (await lstat(root, { bigint: true })).dev
  const recordRules = async (dir: string) => {
    if (!checkedRuleDirs.has(dir)) {
      checkedRuleDirs.add(dir)
      for (const rule of ['.gitignore', '.gitattributes']) {
        const info = await lstatIfPresent(path.join(dir, rule))
        digest.update(JSON.stringify([dir, rule, info ? fileStamp(info) : null]))
      }
    }
  }
  await recordRules(root)
  let size = 0
  for (const name of workPaths) {
    signal?.throwIfAborted()
    const limit = Math.min(MAX_BLOB_BYTES, MAX_TREE_BYTES - size)
    const observed = await inspectWorkFile(root, name, device, limit, checkSpelling)
    if (!observed) {
      if (untrackedSet.has(name)) {
        refuse('SOURCE_CHANGED')
      }
      digest.update(JSON.stringify([name, 'deleted']))
      continue
    }
    const { bytes, info, parents } = observed
    for (const [parent] of parents) {
      await recordRules(parent)
    }
    size += bytes.length
    checkBlob(bytes)
    const entry: WorkEntry = {
      path: name,
      mode: (info.mode & 0o100n) === 0n ? '100644' : '100755',
      oid: createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'),
      sha256: createHash('sha256').update(bytes).digest('hex'),
      size: bytes.length
    }
    digest.update(JSON.stringify([entry, fileStamp(info), parents, untrackedSet.has(name)]))
    const existing = indexBlobs.get(entry.oid) ?? newBlobs.get(entry.oid)
    if (existing === undefined) {
      newBlobs.set(entry.oid, entry.sha256)
      await input.stageBlob?.(entry.oid, bytes)
    } else if (existing !== entry.sha256) {
      refuse('UNSUPPORTED_FILE')
    }
    work.push(entry)
  }
  return { inventory: { index, work, untracked }, digest: digest.digest('hex') }
}
