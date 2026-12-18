import { realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { toWindowsWslUncPath } from '../../../shared/file-access/wsl-paths'
import { gitStreamStdout } from '../../git/command-runner/git-stream-stdout'
import { statIfPresent } from './git-checkpoint-attributes-guard'
import { resolveCheckpointCommit } from './git-checkpoint-repo-probe'
import {
  buildCheckpointEnv,
  checkpointWslDistro,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import { isSafeWslHostPosixPath } from './git-checkpoint-file-identity'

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
    if (wslDistro && candidate.startsWith('/') && !isSafeWslHostPosixPath(candidate)) {
      return false
    }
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
    env: buildCheckpointEnv(),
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

export async function listManualSparseSkipWorktreeEntries(
  target: CheckpointGitTarget,
  env: NodeJS.ProcessEnv
): Promise<DiffFileEntry[]> {
  try {
    const skippedByPath = new Map<string, DiffFileEntry>()
    let buffer = ''
    await gitStreamStdout(['ls-files', '--full-name', '--sparse', '-v', '-s', '-z', '--', '.'], {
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
            const tab = record.indexOf('\t')
            if (tab > 2) {
              const entry = record.slice(tab + 1)
              const [srcMode = '', srcOid = ''] = record.slice(2, tab).split(' ')
              if (
                entry &&
                !entry.endsWith('/') &&
                !entry.includes('\uFFFD') &&
                srcMode !== '160000' &&
                srcMode !== '040000'
              ) {
                const expectedBlobOid =
                  /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(srcOid) && !/^0+$/.test(srcOid)
                    ? srcOid
                    : undefined
                skippedByPath.set(entry, { relFromTop: entry, expectedBlobOid, srcMode })
              }
            }
          }
          nul = buffer.indexOf('\0')
        }
      }
    })
    if (skippedByPath.size === 0) {
      return []
    }
    const stdin = `${[...skippedByPath.keys()].join('\0')}\0`
    const rules = await runCheckpointGit(target, ['sparse-checkout', 'check-rules', '-z'], {
      stdin,
      env,
      maxBuffer: Math.max(Buffer.byteLength(stdin) + 1024, 65_536)
    })
    const matched: DiffFileEntry[] = []
    for (const relPath of rules.stdout.split('\0')) {
      if (!relPath) {
        continue
      }
      const entry = skippedByPath.get(relPath)
      if (entry) {
        matched.push(entry)
      }
    }
    return matched
  } catch {
    return []
  }
}

/** The staging index can be seeded from HEAD. An unindexed checkout can also be added as a gitlink. */
async function workspaceGitlinks(target: CheckpointGitTarget) {
  const [{ stdout }, paths] = await Promise.all([
    runCheckpointGit(target, [
      'ls-files',
      '-t',
      '--stage',
      '--others',
      '--exclude-standard',
      '-z',
      '--',
      '.'
    ]),
    listCheckpointGitlinkPaths(target, 'HEAD')
  ])
  for (const entry of stdout.split('\0')) {
    const embedded = entry.startsWith('? ') && entry.endsWith('/')
    if (embedded || /^[HSM] 160000 /.test(entry)) {
      const name = entry.slice(embedded ? 2 : entry.indexOf('\t') + 1)
      paths.add(path.resolve(target.cwd, name))
    }
  }
  return paths
}

/** Bind the live checkout tree before capture. Once saved, follow only each snapshot's own gitlinks. */
export async function scopedSubmodules(
  target: CheckpointGitTarget,
  tree?: string
): Promise<string[]> {
  const paths = tree
    ? await listCheckpointGitlinkPaths(target, tree)
    : await workspaceGitlinks(target)
  const children: string[] = []
  for (const cwd of paths) {
    if (
      cwd.includes('\uFFFD') ||
      cwd === target.cwd ||
      !isPathWithinCheckpointRoot(target.cwd, cwd, false)
    ) {
      throw new Error(`Unsafe submodule checkout: ${cwd}`)
    }
    const marker = await statIfPresent(path.join(cwd, '.git'))
    if (!marker) {
      continue
    }
    if (!(marker.isDirectory() || marker.isFile()) || (await realpath(cwd)) !== cwd) {
      throw new Error(`Unsafe submodule checkout: ${cwd}`)
    }
    const child = { ...target, cwd }
    if (!tree && !(await resolveCheckpointCommit(child, 'HEAD'))) {
      continue
    }
    children.push(cwd)
    if (!tree) {
      children.push(...(await scopedSubmodules(child)))
    }
  }
  return children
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
  srcMode: string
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
    const metaFields = meta.slice(1).split(' ')
    const srcMode = metaFields[0] ?? ''
    const srcOid = metaFields[2]
    const expectedBlobOid =
      srcOid && /^[0-9a-f]{40,64}$/.test(srcOid) && !/^0+$/.test(srcOid) ? srcOid : undefined
    entries.push({ relFromTop, expectedBlobOid, srcMode })
  }
  return entries
}
