import { open, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { CHECKPOINT_REFS_PREFIX } from '../../native-chat/checkpoints/git/git-checkpoint-env'
import { errorMessage } from '#shared/errors/error-message'
import { parseWslPath } from '../../wsl/filesystem/unc-path-access'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import { offlineGitEnv } from '../command-runner/git-environment/git-process-env'
import {
  gitOptionsForWorktree,
  type GitRuntimeOptions
} from '../command-runner/git-runtime-options'
import { isQuietGitControlFlowExit } from '../command-runner/host-routing/git-command-resolution'
import { resolveCommonDirPath } from '../refs/maintenance/repo-pack-repack-guards'

const CHECKPOINT_REF_PREFIX = `${CHECKPOINT_REFS_PREFIX}/`
// Only the fatal line: Git also reports broken refs from commands that succeed, and Pull must not replay after those.
const DANGLING_CHECKPOINT_REF_PATTERN = /^fatal: bad object refs\/orca\/checkpoints\//m

/** Whether Git refused an operation because an Orca checkpoint ref points at a missing object. */
export function isDanglingCheckpointRefFailure(error: unknown): boolean {
  return DANGLING_CHECKPOINT_REF_PATTERN.test(errorMessage(error))
}

/** Git silently skips a pack whose .pack or .idx is absent or unreadable, so its objects only look missing. */
async function isPackStoreReadable(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<boolean> {
  const { stdout } = await gitExecFileAsync(
    ['rev-parse', '--git-path', 'objects/pack'],
    gitOptionsForWorktree(worktreePath, options)
  )
  const packDir = resolveCommonDirPath(
    worktreePath,
    stdout.trim(),
    parseWslPath(worktreePath)?.distro ?? options.wslDistro
  )
  const names = new Set(
    (await readdir(packDir)).filter((name) => /^pack-.*\.(?:pack|idx)$/.test(name))
  )
  for (const name of names) {
    const partner = name.endsWith('.idx')
      ? name.replace(/\.idx$/, '.pack')
      : name.replace(/\.pack$/, '.idx')
    if (!names.has(partner)) {
      return false
    }
    // Opening, unlike access(), also proves Windows ACLs and locks allow the read.
    await (await open(join(packDir, name), 'r')).close()
  }
  return true
}

/** Drop only checkpoint refs whose object is already gone; valid rewind points stay. */
export async function pruneDanglingCheckpointRefs(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<number> {
  const execOptions = gitOptionsForWorktree(worktreePath, options)
  const partial = await gitExecFileAsync(
    ['config', '--get-regexp', '^(remote\\..*\\.promisor|extensions\\.partialclone)$'],
    execOptions
  )
    .then(({ stdout }) => stdout.trim().length > 0)
    .catch((error: unknown) => {
      if (isQuietGitControlFlowExit(error)) {
        return false
      }
      throw error
    })
  if (partial) {
    return 0
  }
  const listed = await gitExecFileAsync(
    ['for-each-ref', '--format=%(refname) %(objectname) %(symref)', CHECKPOINT_REF_PREFIX],
    execOptions
  )
  const refs = listed.stdout.split(/\r?\n/).flatMap((line) => {
    const [ref, oid, symref] = line.split(' ')
    return ref?.startsWith(CHECKPOINT_REF_PREFIX) && oid && !symref ? [{ ref, oid }] : []
  })
  if (refs.length === 0) {
    return 0
  }

  const oids = [...new Set(refs.map(({ oid }) => oid))]
  const checked = await gitExecFileAsync(
    ['cat-file', '--batch-check=%(objectname) %(objecttype)'],
    {
      ...execOptions,
      env: offlineGitEnv(),
      stdin: oids.map((oid) => `${oid}\n`).join('')
    }
  )
  // Git also calls an unreadable loose object missing, and only then explains itself on stderr.
  if (checked.stderr.trim()) {
    return 0
  }
  const missing = new Set(
    checked.stdout.split(/\r?\n/).flatMap((line) => {
      const [oid, type] = line.trim().split(' ')
      return oid && type === 'missing' ? [oid] : []
    })
  )
  const dangling = refs.filter(({ oid }) => missing.has(oid))
  if (dangling.length === 0 || !(await isPackStoreReadable(worktreePath, options))) {
    return 0
  }

  // The old object id spares a ref recreated meanwhile; --no-deref spares the target of one made symbolic.
  await gitExecFileAsync(['update-ref', '--no-deref', '--stdin', '-z'], {
    ...execOptions,
    stdin: dangling.map(({ ref, oid }) => `delete ${ref}\0${oid}\0`).join('')
  })
  return dangling.length
}

/** Retry once after dropping unusable checkpoint refs; other failures pass through unchanged. */
export async function withDanglingCheckpointRefRecovery<T>(
  worktreePath: string,
  options: GitRuntimeOptions,
  run: () => Promise<T>
): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (!isDanglingCheckpointRefFailure(error)) {
      throw error
    }
    let removed: number
    try {
      removed = await pruneDanglingCheckpointRefs(worktreePath, options)
    } catch {
      throw error
    }
    if (removed === 0) {
      throw error
    }
    return run()
  }
}

export function gitWithDanglingCheckpointRefRecovery(
  worktreePath: string,
  options: GitRuntimeOptions,
  args: string[]
): Promise<{ stdout: string; stderr: string }> {
  return withDanglingCheckpointRefRecovery(worktreePath, options, () =>
    gitExecFileAsync(args, gitOptionsForWorktree(worktreePath, options))
  )
}
