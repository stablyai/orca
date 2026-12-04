import { createHash } from 'node:crypto'
import { lstat, readdir, readlink, stat } from 'node:fs/promises'
import path from 'node:path'
import { toWindowsWslUncPath } from '../../../shared/file-access/wsl-paths'
import { gitStreamStdout } from '../../git/command-runner/git-stream-stdout'
import {
  checkpointWslDistro,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'

export function isPathWithinCheckpointRoot(
  root: string,
  candidate: string,
  isPosix: boolean
): boolean {
  const rel = isPosix ? path.posix.relative(root, candidate) : path.relative(root, candidate)
  const sep = isPosix ? '/' : path.sep
  return (
    rel === '' ||
    (!(isPosix ? path.posix.isAbsolute(rel) : path.isAbsolute(rel)) &&
      rel !== '..' &&
      !rel.startsWith(`..${sep}`))
  )
}

export async function listPopulatedSubmodules(target: CheckpointGitTarget): Promise<string[]> {
  const wslDistro = checkpointWslDistro(target.cwd, target.wslDistro)
  const result = await runCheckpointGit(target, ['submodule', 'status', '--recursive'], {
    allowNonZeroExit: true
  })
  if (result.exitCode !== 0 || !result.stdout.trim()) {
    return []
  }
  const isPosix = Boolean(wslDistro && target.cwd.startsWith('/'))
  const baseRoot = isPosix ? path.posix.resolve(target.cwd) : path.resolve(target.cwd)
  const resolveSubPath = (rel: string): string =>
    isPosix ? path.posix.resolve(baseRoot, rel) : path.resolve(baseRoot, rel)
  const pathExistsOnHost = async (candidate: string): Promise<boolean> => {
    const hostPath =
      wslDistro && process.platform === 'win32' && candidate.startsWith('/')
        ? toWindowsWslUncPath(candidate, wslDistro)
        : candidate
    return stat(hostPath).then(
      () => true,
      () => false
    )
  }
  const paths: string[] = []
  for (const line of result.stdout.split(/\r?\n/)) {
    // Leading '-' marks uninitialized submodules; skip them.
    const match = /^[ +U][0-9a-f]{40,64} (.+)$/.exec(line)
    if (!match?.[1]) {
      continue
    }
    const raw = match[1]
    const stripped = raw.replace(/ \([^()]+\)$/, '')
    let resolved = resolveSubPath(raw)
    if (stripped !== raw && !(await pathExistsOnHost(resolved))) {
      resolved = resolveSubPath(stripped)
    }
    if (isPathWithinCheckpointRoot(baseRoot, resolved, isPosix)) {
      paths.push(resolved)
    }
  }
  return paths
}

export async function pathStatFingerprint(hostPath: string): Promise<string> {
  try {
    const info = await lstat(hostPath)
    return `${info.mode}:${info.size}:${info.mtimeMs}:${info.ino}`
  } catch {
    return 'absent'
  }
}

/** Hash a disk file off Electron main using Git (matching restore's attributes), or hash a small symlink target directly. */
export async function hashDiskAsGitBlob(
  input: { baseDir: string; relPath: string; hostPath: string; wslDistro?: string | null },
  oidLength: number
): Promise<string | null> {
  try {
    const info = await lstat(input.hostPath)
    if (info.isSymbolicLink()) {
      const bytes = Buffer.from(await readlink(input.hostPath), 'utf8')
      const algorithm = oidLength === 64 ? 'sha256' : 'sha1'
      return createHash(algorithm).update(`blob ${bytes.byteLength}\0`).update(bytes).digest('hex')
    }
    if (!info.isFile()) {
      return null
    }
    const hashed = await runCheckpointGit(
      { cwd: input.baseDir, wslDistro: input.wslDistro },
      ['hash-object', '--no-filters', '--', input.relPath],
      { allowNonZeroExit: true }
    )
    const oid = hashed.exitCode === 0 ? hashed.stdout.trim() : ''
    return /^[0-9a-f]{40,64}$/.test(oid) ? oid : null
  } catch {
    return null
  }
}

export async function isEmptyDirectoryTree(hostPath: string): Promise<boolean> {
  try {
    const info = await lstat(hostPath)
    if (!info.isDirectory()) {
      return false
    }
    const entries = await readdir(hostPath)
    for (const entry of entries) {
      if (!(await isEmptyDirectoryTree(path.join(hostPath, entry)))) {
        return false
      }
    }
    return true
  } catch {
    return false
  }
}

/** Stream-check whether `commitOid` contains at least one file under `target.cwd` (never unioning live `.git/index`). */
export async function hasTrackedFilesInCheckpoint(
  target: CheckpointGitTarget,
  commitOid: string
): Promise<boolean> {
  const wslDistro = checkpointWslDistro(target.cwd, target.wslDistro)
  let found = false
  await gitStreamStdout(['ls-tree', '-r', '--name-only', '-z', commitOid, '--', '.'], {
    cwd: target.cwd,
    ...(wslDistro ? { wslDistro } : {}),
    ...(target.signal ? { signal: target.signal } : {}),
    ...(target.timeoutMs !== undefined ? { timeoutMs: target.timeoutMs } : {}),
    admissionTier: 'interactive',
    onStdout: (chunk) => {
      if (chunk.length > 0) {
        found = true
        return true
      }
      return undefined
    }
  })
  return found
}

export async function listManualSparseSkipWorktreePaths(
  target: CheckpointGitTarget,
  env: NodeJS.ProcessEnv
): Promise<string[]> {
  try {
    const skipped: string[] = []
    let buffer = ''
    await gitStreamStdout(['ls-files', '--full-name', '--sparse', '-v', '-z', '--', '.'], {
      cwd: target.cwd,
      env,
      ...(target.signal ? { signal: target.signal } : {}),
      admissionTier: 'interactive',
      onStdout: (chunk) => {
        buffer += chunk
        let nul = buffer.indexOf('\0')
        while (nul !== -1) {
          const record = buffer.slice(0, nul)
          buffer = buffer.slice(nul + 1)
          const tag = record.charCodeAt(0)
          if (tag === 83 || tag === 115) {
            const entry = record.slice(2)
            if (!entry.endsWith('/') && !entry.includes('\uFFFD')) {
              skipped.push(entry)
            }
          }
          nul = buffer.indexOf('\0')
        }
      }
    })
    if (skipped.length === 0) {
      return []
    }
    const stdin = `${skipped.join('\0')}\0`
    const rules = await runCheckpointGit(target, ['sparse-checkout', 'check-rules', '-z'], {
      stdin,
      env,
      maxBuffer: Math.max(Buffer.byteLength(stdin) + 1024, 65_536)
    })
    return rules.stdout.split('\0').filter((entry) => entry.length > 0)
  } catch {
    return []
  }
}

export async function listCheckpointGitlinkPaths(
  target: CheckpointGitTarget,
  commitOid: string
): Promise<Set<string>> {
  const wslDistro = checkpointWslDistro(target.cwd, target.wslDistro)
  const result = await runCheckpointGit(target, ['ls-tree', '-r', '-z', commitOid, '--', '.'], {
    allowNonZeroExit: true
  })
  const gitlinks = new Set<string>()
  if (result.exitCode !== 0 || !result.stdout) {
    return gitlinks
  }
  const isPosix = Boolean(wslDistro && target.cwd.startsWith('/'))
  const baseRoot = isPosix ? path.posix.resolve(target.cwd) : path.resolve(target.cwd)
  for (const record of result.stdout.split('\0')) {
    if (!record.startsWith('160000 ')) {
      continue
    }
    const tab = record.indexOf('\t')
    if (tab !== -1) {
      const subPath = record.slice(tab + 1)
      gitlinks.add(
        isPosix ? path.posix.resolve(baseRoot, subPath) : path.resolve(baseRoot, subPath)
      )
    }
  }
  return gitlinks
}

export type DiffFileEntry = {
  relFromTop: string
  expectedBlobOid: string | undefined
}

export function parseDiffFilesRaw(stdout: string): DiffFileEntry[] {
  const entries: DiffFileEntry[] = []
  const parts = stdout.split('\0')
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const meta = parts[i]!
    const relFromTop = parts[i + 1]!
    if (!relFromTop || meta.startsWith(':160000 ')) {
      continue
    }
    if (relFromTop.includes('\uFFFD')) {
      throw new Error('Cannot restore checkpoint with non-UTF-8 tracked path names.')
    }
    const srcOid = meta.slice(1).split(' ')[2]
    const expectedBlobOid =
      srcOid && /^[0-9a-f]{40,64}$/.test(srcOid) && !/^0+$/.test(srcOid) ? srcOid : undefined
    entries.push({ relFromTop, expectedBlobOid })
  }
  return entries
}

export async function listCheckpointBlobOids(
  target: CheckpointGitTarget,
  commitOid: string,
  paths: readonly string[]
): Promise<Map<string, string>> {
  const oids = new Map<string, string>()
  if (paths.length === 0) {
    return oids
  }
  const treeInfo = await runCheckpointGit(target, ['ls-tree', '-z', commitOid, '--', ...paths], {
    allowNonZeroExit: true
  })
  for (const record of treeInfo.stdout.split('\0')) {
    const tab = record.indexOf('\t')
    if (tab !== -1) {
      const oid = record.slice(0, tab).split(' ')[2]
      if (oid) {
        oids.set(record.slice(tab + 1), oid)
      }
    }
  }
  return oids
}
