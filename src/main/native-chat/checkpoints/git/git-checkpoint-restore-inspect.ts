import { stat } from 'node:fs/promises'
import path from 'node:path'
import { toWindowsWslUncPath } from '#shared/file-access/wsl-paths'
import { gitStreamStdout } from '../../../git/command-runner/git-stream-stdout'
import {
  buildCheckpointEnv,
  checkpointWslDistro,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import { isSafeWslHostPosixPath } from './git-checkpoint-file-identity'
import { listUnopenedFolders } from './git-checkpoint-unread-files'

// Ref names cannot contain spaces but can contain parentheses, e.g. `(heads/fix(ui))`.
const SUBMODULE_DESCRIBE_SUFFIX = / \([^ ]+\)$/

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
    const stripped = raw.replace(SUBMODULE_DESCRIBE_SUFFIX, '')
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

/** Where the checkpoint's `.gitmodules` puts its submodules, or null when that cannot be read. */
export async function listCheckpointSubmodulePaths(
  target: CheckpointGitTarget,
  commitOid: string
): Promise<Set<string> | null> {
  const run = (args: string[]) => runCheckpointGit(target, args, { allowNonZeroExit: true })
  const [prefix, file, config] = await Promise.all([
    run(['rev-parse', '--show-prefix']),
    run(['ls-tree', '-z', '--full-tree', commitOid, '--', '.gitmodules']),
    run([
      'config',
      '--blob',
      `${commitOid}:.gitmodules`,
      '-z',
      '--get-regexp',
      '^submodule\\..*\\.path$'
    ])
  ])
  if (prefix.exitCode !== 0 || file.exitCode !== 0) {
    return null
  }
  const paths = new Set<string>()
  if (!file.stdout) {
    return paths
  }
  // Exit 1 is either no submodule with a path or a file Git cannot parse; only the latter prints why.
  if (config.exitCode !== 0 && (config.exitCode !== 1 || config.stderr.trim())) {
    return null
  }
  const wslDistro = checkpointWslDistro(target.cwd, target.wslDistro)
  const isPosix = Boolean(wslDistro && target.cwd.startsWith('/'))
  const baseRoot = isPosix ? path.posix.resolve(target.cwd) : path.resolve(target.cwd)
  const cwdFromTop = `/${prefix.stdout.replace(/\r?\n$/, '')}`
  for (const record of config.stdout.split('\0')) {
    const valueStart = record.indexOf('\n') + 1
    if (valueStart === 0) {
      continue
    }
    const fromCwd = path.posix.relative(cwdFromTop, `/${record.slice(valueStart)}`)
    paths.add(isPosix ? path.posix.resolve(baseRoot, fromCwd) : path.resolve(baseRoot, fromCwd))
  }
  return paths
}

export type DiffFileEntry = {
  relFromTop: string
  expectedBlobOid: string | undefined
  srcMode: string
}

function parseDiffFilesRaw(stdout: string): DiffFileEntry[] {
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

/** Read the checkpoint into the scratch index and list its files that differ on disk. */
export async function listFilesChangedSinceCheckpoint(input: {
  target: CheckpointGitTarget
  commitOid: string
  env: NodeJS.ProcessEnv
  sparseCheckout: boolean
  indexGitArgs: readonly string[]
  worktreeGitArgs: readonly string[]
}): Promise<DiffFileEntry[]> {
  const { target, commitOid, env, indexGitArgs, worktreeGitArgs } = input
  const readTreeArgs = input.sparseCheckout
    ? [
        ...indexGitArgs,
        '-c',
        'index.sparse=true',
        '-c',
        'advice.sparseIndexExpanded=false',
        'read-tree',
        '--reset',
        commitOid
      ]
    : [...indexGitArgs, 'read-tree', commitOid]
  await runCheckpointGit(target, readTreeArgs, { env, terminationBarrier: true })
  // Refresh scratch-index stat data without running LFS clean filters so .git/lfs/objects never grows.
  await runCheckpointGit(target, [...worktreeGitArgs, 'update-index', '-q', '--refresh'], {
    env,
    allowNonZeroExit: true,
    terminationBarrier: true
  })
  const diffRaw = await runCheckpointGit(
    target,
    [...worktreeGitArgs, 'diff-files', '--raw', '-z', '--', '.'],
    { env, allowNonZeroExit: true }
  )
  if (diffRaw.exitCode !== 0) {
    throw new Error(
      diffRaw.stderr.trim() || 'Could not inspect the workspace for checkpoint restore.'
    )
  }
  await listUnopenedFolders({ target, env, gitArgs: worktreeGitArgs, stderr: diffRaw.stderr })
  return parseDiffFilesRaw(diffRaw.stdout)
}
