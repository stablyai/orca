import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { gitStreamStdout } from '../../git/command-runner/git-stream-stdout'
import {
  checkpointWslDistro,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
export { readCaptureConfig } from './git-checkpoint-capture-config'

/** Resolve the repository root containing .git for a local directory without spawning Git. */
export async function resolveLocalGitTopLevel(
  cwd: string,
  signal?: AbortSignal
): Promise<string | null> {
  let current = path.resolve(cwd)
  for (let depth = 0; depth < 64; depth++) {
    if (signal?.aborted) {
      return null
    }
    try {
      await stat(path.join(current, '.git'))
      return current
    } catch {
      const parent = path.dirname(current)
      if (parent === current) {
        return null
      }
      current = parent
    }
  }
  return null
}

/** Resolve the real .git directory for a local repo or linked worktree without spawning Git. */
export async function resolveLocalGitDir(cwd: string): Promise<string | null> {
  const root = await resolveLocalGitTopLevel(cwd)
  if (!root) {
    return null
  }
  const dotGit = path.join(root, '.git')
  try {
    const info = await stat(dotGit)
    if (info.isDirectory()) {
      return dotGit
    }
    if (info.isFile()) {
      const content = await readFile(dotGit, 'utf8')
      const match = /^gitdir:\s*(.+)$/m.exec(content)
      if (match?.[1]) {
        return path.resolve(root, match[1].replace(/\r?\n$/, ''))
      }
    }
    return null
  } catch {
    return null
  }
}

/** Resolve the common .git directory for a local repo or linked worktree without spawning Git. */
export async function resolveLocalGitCommonDir(cwd: string): Promise<string | null> {
  const gitDir = await resolveLocalGitDir(cwd)
  if (!gitDir) {
    return null
  }
  try {
    const common = (await readFile(path.join(gitDir, 'commondir'), 'utf8')).trim()
    return common ? path.resolve(gitDir, common) : gitDir
  } catch {
    return gitDir
  }
}

/** Resolve gitCommonDir for local or WSL targets before publishing any checkpoint ref. */
export async function resolveCheckpointGitCommonDir(
  target: CheckpointGitTarget
): Promise<string | null> {
  const wslDistro = checkpointWslDistro(target.cwd, target.wslDistro)
  if (!wslDistro) {
    return resolveLocalGitCommonDir(target.cwd)
  }
  const result = await runCheckpointGit(target, ['rev-parse', '--git-common-dir'], {
    allowNonZeroExit: true
  })
  const raw = result.exitCode === 0 ? result.stdout.replace(/\r?\n$/, '') : ''
  if (!raw) {
    return null
  }
  return raw.startsWith('/') ? raw : path.posix.resolve(target.cwd, raw)
}

/** Resolve the index file path for a local repo or linked worktree without spawning Git. */
export async function resolveLocalGitIndexPath(cwd: string): Promise<string | null> {
  const gitDir = await resolveLocalGitDir(cwd)
  return gitDir ? path.join(gitDir, 'index') : null
}

/** Fast check for an active .git/index.lock without spawning Git. */
export async function isLocalGitIndexLocked(
  cwd: string,
  wslDistro?: string | null
): Promise<boolean> {
  if (checkpointWslDistro(cwd, wslDistro)) {
    return false
  }
  const indexPath = await resolveLocalGitIndexPath(cwd)
  if (!indexPath) {
    return false
  }
  try {
    await stat(`${indexPath}.lock`)
    return true
  } catch {
    return false
  }
}

export async function isGitCheckpointRepository(target: CheckpointGitTarget): Promise<boolean> {
  const wslDistro = checkpointWslDistro(target.cwd, target.wslDistro)
  if (!wslDistro) {
    try {
      const info = await stat(target.cwd)
      if (!info.isDirectory()) {
        return false
      }
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return false
      }
      throw error
    }
    if ((await resolveLocalGitTopLevel(target.cwd)) === null) {
      return false
    }
  }
  const result = await runCheckpointGit(target, ['rev-parse', '--is-inside-work-tree'], {
    allowNonZeroExit: true
  })
  return result.exitCode === 0 && result.stdout.trim() === 'true'
}

export type CaptureRepositoryInfo = {
  gitCommonDir: string
  indexPath: string | undefined
  topLevel: string | undefined
  prefix: string
  headExists: boolean
  head: string | undefined
}

/** Git 2.25+ safe repository inspection; falls back cleanly when --path-format=absolute is absent. */
export async function resolveCaptureRepository(
  target: CheckpointGitTarget
): Promise<CaptureRepositoryInfo> {
  const modern = await runCheckpointGit(
    target,
    [
      'rev-parse',
      '--path-format=absolute',
      '--git-common-dir',
      '--git-path',
      'index',
      '--show-toplevel',
      '--show-prefix'
    ],
    { allowNonZeroExit: true }
  )
  let gitCommonDir: string
  let indexPath: string | undefined
  let topLevel: string | undefined
  let prefix = ''
  const modernLines = modern.stdout.split(/\r?\n/)
  if (
    modern.exitCode === 0 &&
    modernLines.length >= 4 &&
    !modernLines[0]!.startsWith('--path-format')
  ) {
    gitCommonDir = modernLines[0]!
    indexPath = modernLines[1] || undefined
    topLevel = modernLines[2] || undefined
    prefix = modernLines[3] ?? ''
  } else {
    const legacy = await runCheckpointGit(target, [
      'rev-parse',
      '--git-common-dir',
      '--show-toplevel',
      '--show-prefix'
    ])
    const lines = legacy.stdout.split(/\r?\n/)
    const rawCommon = lines[0] ?? ''
    gitCommonDir = path.isAbsolute(rawCommon) ? rawCommon : path.resolve(target.cwd, rawCommon)
    topLevel = lines[1] || undefined
    prefix = lines[2] ?? ''
  }
  const head = await resolveHeadCommit(target)
  return {
    gitCommonDir,
    indexPath,
    topLevel,
    prefix,
    headExists: head !== null,
    head: head ?? undefined
  }
}

export async function resolveHeadCommit(target: CheckpointGitTarget): Promise<string | null> {
  const result = await runCheckpointGit(
    target,
    ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'],
    { allowNonZeroExit: true }
  )
  const oid = result.stdout.trim()
  return result.exitCode === 0 && /^[0-9a-f]{40,64}$/.test(oid) ? oid : null
}

export async function resolveCheckpointCommit(
  target: CheckpointGitTarget,
  checkpointRef: string
): Promise<string | null> {
  const result = await runCheckpointGit(
    target,
    ['rev-parse', '--verify', '--quiet', `${checkpointRef}^{commit}`],
    { allowNonZeroExit: true }
  )
  const oid = result.stdout.trim()
  return result.exitCode === 0 && /^[0-9a-f]{40,64}$/.test(oid) ? oid : null
}

export async function isWorkspaceIgnored(
  target: CheckpointGitTarget,
  prefix: string
): Promise<boolean> {
  if (!prefix) {
    return false
  }
  const segment = prefix.slice(0, -1).split('/').at(-1)
  if (!segment) {
    return false
  }
  const result = await runCheckpointGit(target, ['check-ignore', '-q', '--', `../${segment}`], {
    allowNonZeroExit: true
  })
  return result.exitCode === 0
}

/** Capped LRU of indexes known to carry no assume-unchanged or skip-worktree entries. */
const MAX_UNFLAGGED_CACHE = 2_048
const unflaggedIndexes = new Map<string, string>()

function setUnflaggedCache(key: string, statSig: string): void {
  if (unflaggedIndexes.has(key)) {
    unflaggedIndexes.delete(key)
  } else if (unflaggedIndexes.size >= MAX_UNFLAGGED_CACHE) {
    const oldest = unflaggedIndexes.keys().next().value
    if (oldest !== undefined) {
      unflaggedIndexes.delete(oldest)
    }
  }
  unflaggedIndexes.set(key, statSig)
}

export async function hasFlaggedIndexEntries(target: CheckpointGitTarget): Promise<boolean> {
  const wslDistro = checkpointWslDistro(target.cwd, target.wslDistro)
  const cacheKey = `${wslDistro ?? ''}\0${target.cwd}`
  let indexStat: string | null = null
  if (!wslDistro) {
    try {
      const indexPath = await resolveLocalGitIndexPath(target.cwd)
      if (indexPath) {
        const info = await stat(indexPath)
        indexStat = `${info.mtimeMs}:${info.size}`
        if (unflaggedIndexes.get(cacheKey) === indexStat) {
          return false
        }
      }
    } catch {
      // Missing or unreadable index falls through to stream scan.
    }
  }
  let flagged = false
  let recordStart = true
  await gitStreamStdout(['ls-files', '-v', '-z'], {
    cwd: target.cwd,
    ...(wslDistro ? { wslDistro } : {}),
    ...(target.signal ? { signal: target.signal } : {}),
    ...(target.timeoutMs !== undefined ? { timeoutMs: target.timeoutMs } : {}),
    admissionTier: 'interactive',
    onStdout: (chunk) => {
      let start = 0
      while (start < chunk.length && !flagged) {
        if (recordStart) {
          const code = chunk.charCodeAt(start)
          flagged = (code >= 97 && code <= 122) || code === 83
          if (flagged) {
            return true
          }
        }
        const end = chunk.indexOf('\0', start)
        recordStart = end !== -1
        if (!recordStart) {
          break
        }
        start = end + 1
      }
      return undefined
    }
  })
  if (flagged) {
    unflaggedIndexes.delete(cacheKey)
  } else if (indexStat !== null) {
    setUnflaggedCache(cacheKey, indexStat)
  }
  return flagged
}
