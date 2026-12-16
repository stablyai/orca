import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { randomUUID } from 'node:crypto'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { runProcess } from '@orca/process-host'
import { decodeGitCQuotedPath } from '../../../shared/git/paths/git-cquoted-path.ts'

export type TemporaryStorageGit = (
  cwd: string,
  args: readonly string[],
  input?: string,
  signal?: AbortSignal,
  indexFile?: string,
  objectDirectory?: string
) => Promise<string>
export const TEMPORARY_CHECKOUT_ARCHIVE_NAME = 'temporary-checkout-archive'
export function temporaryCheckoutArchiveRoot(stateDirectory: string): string {
  return join(stateDirectory, 'state', 'temporary-checkout-archives')
}
export const temporaryArchiveOid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

export function temporaryArchiveGit(run?: TemporaryStorageGit): TemporaryStorageGit {
  return async (cwd, args, input, signal, indexFile, objectDirectory) => {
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
      return run(cwd, safe, input, signal, indexFile, objectDirectory)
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
        GIT_ATTR_NOSYSTEM: '1',
        ...(indexFile ? { GIT_INDEX_FILE: indexFile } : {}),
        ...(objectDirectory ? { GIT_OBJECT_DIRECTORY: objectDirectory } : {})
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
    const directory = await lstat(join(root, 'info')).catch((error: unknown) => {
      if (isDefinitiveAbsence(error)) {
        return null
      }
      throw error
    })
    if (directory && (!directory.isDirectory() || directory.isSymbolicLink())) {
      throw new Error('Git object metadata is not a plain directory')
    }
    const path = join(root, 'info', 'alternates')
    const info = await lstat(path).catch((error: unknown) => {
      if (isDefinitiveAbsence(error)) {
        return null
      }
      throw error
    })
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
