import { randomUUID } from 'node:crypto'
import { lstat, readFile, readdir, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { runProcess } from '@orca/process-host'
import { decodeGitCQuotedPath } from '../../../shared/git/paths/git-cquoted-path.ts'
import {
  temporaryArchiveDigest,
  temporaryArchiveDirectory,
  copyTemporaryArchivePayload
} from './native-chat-temporary-archive-files.ts'

export type TemporaryStorageGit = (
  cwd: string,
  args: readonly string[],
  input?: string,
  signal?: AbortSignal
) => Promise<string>
export const TEMPORARY_CHECKOUT_ARCHIVE_NAME = 'temporary-checkout-archive'
export function temporaryCheckoutArchiveRoot(stateDirectory: string): string {
  return join(stateDirectory, 'state', 'temporary-checkout-archives')
}
export const temporaryArchiveOid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

export function temporaryArchiveGit(run?: TemporaryStorageGit): TemporaryStorageGit {
  return async (cwd, args, input, signal) => {
    if (
      [
        'GIT_DIR',
        'GIT_WORK_TREE',
        'GIT_COMMON_DIR',
        'GIT_OBJECT_DIRECTORY',
        'GIT_ALTERNATE_OBJECT_DIRECTORIES',
        'GIT_INDEX_FILE',
        'GIT_NAMESPACE'
      ].some((key) => process.env[key])
    ) {
      throw new Error('Inherited Git routing is not safe for reclamation')
    }
    const safe = [
      '--no-optional-locks',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.autocrlf=false',
      '-c',
      'gc.auto=0',
      '-c',
      'gc.pruneExpire=never',
      '-c',
      'core.longpaths=true',
      '-c',
      'core.fsync=all',
      '-c',
      'core.fsyncObjectFiles=true',
      '-c',
      'pack.threads=1',
      '-c',
      'pack.windowMemory=32m',
      '-c',
      'pack.deltaCacheSize=16m',
      '-c',
      'protocol.allow=never',
      '-c',
      `core.hooksPath=${join(cwd, `.orca-absent-hooks-${randomUUID()}`)}`,
      ...args
    ]
    if (run) {
      return run(cwd, safe, input, signal)
    }
    const result = await runProcess({
      program: 'git',
      args: ['-C', cwd, ...safe],
      input,
      signal,
      env: {
        ...process.env,
        GIT_NO_LAZY_FETCH: '1',
        GIT_OPTIONAL_LOCKS: '0',
        GIT_ATTR_NOSYSTEM: '1'
      },
      timeoutMs: 300_000,
      maxOutputBytes: 8 * 1024 * 1024,
      killOnOutputLimit: true,
      terminationBarrier: true
    })
    if (result.code !== 0 || result.timedOut || result.outputTruncated) {
      throw new Error(
        `Checkout preservation Git failed (${args.find((arg) => ['bundle', 'fsck', 'diff', 'ls-files', 'check-attr', 'update-ref', 'hash-object'].includes(arg)) ?? 'metadata'}; exit=${result.code}; timeout=${result.timedOut}; truncated=${result.outputTruncated}): ${result.stderr.slice(-1000)}`
      )
    }
    return result.stdout
  }
}

export async function temporaryObjectDirectories(objects: string): Promise<string[]> {
  const pending = [objects]
  const found = new Set<string>()
  while (pending.length) {
    if (found.size > 512) {
      throw new Error('Too many Git object dependencies')
    }
    const root = await realpath(pending.pop()!)
    if (found.has(root)) {
      continue
    }
    found.add(root)
    const path = join(root, 'info', 'alternates')
    const info = await lstat(path).catch(() => null)
    if (!info) {
      continue
    }
    if (!info.isFile() || info.size > 1024 * 1024) {
      throw new Error('Git alternates cannot be verified')
    }
    const lines = (await readFile(path, 'utf8')).split('\n').filter(Boolean)
    for (const line of lines) {
      const decoded = decodeGitCQuotedPath(line)
      if (!decoded || /[\r\n\0\ufffd]/.test(decoded)) {
        throw new Error('Git alternate path cannot be verified')
      }
      pending.push(resolve(root, decoded))
    }
  }
  return [...found]
}

export async function preserveTemporaryGitObjects(
  objects: string,
  store: string,
  reserve: number,
  stopped: () => boolean,
  verified: Set<string>
): Promise<void> {
  for (const sourceRoot of await temporaryObjectDirectories(objects)) {
    const pending = ['']
    while (pending.length) {
      if (stopped()) {
        throw new Error('Git preservation was cancelled')
      }
      const part = pending.pop()!
      if (
        part === 'info' ||
        part === join('pack', 'multi-pack-index') ||
        part === join('pack', 'multi-pack-index.d')
      ) {
        continue
      }
      const source = join(sourceRoot, part)
      const info = await lstat(source)
      if (info.isDirectory() && !info.isSymbolicLink()) {
        await temporaryArchiveDirectory(join(store, 'objects', part))
        for (const name of await readdir(source)) {
          pending.push(join(part, name))
        }
      } else if (info.isFile() && !info.isSymbolicLink()) {
        const target = join(store, 'objects', part)
        const exists = await lstat(target).catch(() => null)
        const identity = (entry: typeof info) =>
          `${entry.dev}:${entry.ino}:${entry.size}:${entry.mtimeMs}:${entry.ctimeMs}`
        const key = `${source}:${identity(info)}:${exists ? identity(exists) : ''}`
        if (exists && verified.has(key)) {
          continue
        }
        if (!exists) {
          await copyTemporaryArchivePayload(source, target, reserve)
        } else if (
          !exists.isFile() ||
          exists.isSymbolicLink() ||
          (await temporaryArchiveDigest(source)) !== (await temporaryArchiveDigest(target))
        ) {
          throw new Error(`Git archive object collision or corruption: ${part}`)
        }
        const preserved = await lstat(target)
        verified.add(`${source}:${identity(info)}:${identity(preserved)}`)
      } else {
        throw new Error('Git objects contain an unsupported entry')
      }
    }
  }
}

export async function checkpointTemporaryGitArchive(
  store: string,
  verifier: string,
  bundles: string,
  git: TemporaryStorageGit,
  manifest: string,
  roots: { oid: string; commit?: string }[],
  id: string
): Promise<{ checkpoint: string; bundle: string }> {
  const pendingRefs = (
    await git(store, [
      'for-each-ref',
      '--format=%(refname)',
      'refs/orca-pending',
      'refs/heads/pending'
    ])
  )
    .split('\n')
    .filter(Boolean)
  if (
    pendingRefs.some(
      (ref) => ref !== 'refs/heads/pending' && !/^refs\/orca-pending\/[0-9a-f]{40}$/.test(ref)
    )
  ) {
    throw new Error('Archive pending ref namespace is invalid')
  }
  if (pendingRefs.length) {
    await git(
      store,
      ['update-ref', '--stdin'],
      pendingRefs.map((ref) => `delete ${ref}\n`).join('')
    )
  }
  let previous = ''
  try {
    previous = (await git(store, ['rev-parse', '--verify', 'refs/heads/recovery'])).trim()
  } catch {
    /* First archive has no predecessor. */
  }
  const blob = (await git(store, ['hash-object', '-w', '--stdin'], manifest)).trim()
  const tree = (await git(store, ['mktree'], `100644 blob ${blob}\tmanifest.json\n`)).trim()
  const parents = [
    ...new Set([previous, ...roots.map((root) => root.commit ?? '')].filter(Boolean))
  ]
  if (parents.length > 20_000 || parents.some((parent) => !temporaryArchiveOid.test(parent))) {
    throw new Error('Too many archive history roots')
  }
  const commit = (
    await git(
      store,
      ['hash-object', '-t', 'commit', '-w', '--stdin'],
      `tree ${tree}\n${parents.map((parent) => `parent ${parent}\n`).join('')}author Orca recovery <recovery@orca.invalid> 0 +0000\ncommitter Orca recovery <recovery@orca.invalid> 0 +0000\n\nPreserved temporary checkout ${id}\n`
    )
  ).trim()
  const refs = [...new Set(roots.map((root) => root.oid))]
  if (refs.some((oid) => !temporaryArchiveOid.test(oid))) {
    throw new Error('Invalid archive object id')
  }
  await git(
    store,
    ['update-ref', '--stdin'],
    `${[
      `update refs/heads/pending ${commit}`,
      ...refs.map((oid) => `update refs/orca-pending/${oid} ${oid}`)
    ].join('\n')}\n`
  )
  const bundle = join(bundles, `${id}.bundle`)
  await git(store, ['bundle', 'create', bundle, '--all', ...(previous ? [`^${previous}`] : [])])
  const handle = await import('node:fs/promises').then(({ open }) => open(bundle, 'r'))
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
  await git(verifier, ['bundle', 'verify', bundle])
  await git(verifier, ['bundle', 'unbundle', bundle])
  await git(verifier, ['fsck', '--connectivity-only', '--no-dangling', '--no-reflogs', commit])
  await git(verifier, ['update-ref', 'refs/heads/recovery', commit])
  await git(store, [
    'update-ref',
    'refs/heads/recovery',
    commit,
    previous || '0'.repeat(commit.length)
  ])
  await git(
    store,
    ['update-ref', '--stdin'],
    `${[
      `delete refs/heads/pending ${commit}`,
      ...refs.map((oid) => `delete refs/orca-pending/${oid} ${oid}`)
    ].join('\n')}\n`
  )
  return { checkpoint: commit, bundle }
}
