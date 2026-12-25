import { CHECKPOINT_REFS_PREFIX } from '../../native-chat/checkpoints/git-checkpoint-env'
import { errorMessage } from '#shared/errors/error-message'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import { offlineGitEnv } from '../command-runner/git-environment/git-process-env'
import {
  gitOptionsForWorktree,
  type GitRuntimeOptions
} from '../command-runner/git-runtime-options'
import { isQuietGitControlFlowExit } from '../command-runner/host-routing/git-command-resolution'

const CHECKPOINT_REF_PREFIX = `${CHECKPOINT_REFS_PREFIX}/`
// Only the fatal line: Git also reports broken refs from commands that succeed, and Pull must not replay after those.
const DANGLING_CHECKPOINT_REF_PATTERN = /^fatal: bad object refs\/orca\/checkpoints\//m

/** Whether Git refused an operation because an Orca checkpoint ref points at a missing object. */
export function isDanglingCheckpointRefFailure(error: unknown): boolean {
  return DANGLING_CHECKPOINT_REF_PATTERN.test(errorMessage(error))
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
  // Git also calls an unreadable object missing, but only then explains itself on stderr.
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
  if (dangling.length === 0) {
    return 0
  }

  // The old object id keeps a ref a checkpoint recreated meanwhile from being deleted.
  try {
    await gitExecFileAsync(['update-ref', '--stdin', '-z'], {
      ...execOptions,
      stdin: dangling.map(({ ref, oid }) => `delete ${ref}\0${oid}\0`).join('')
    })
    return dangling.length
  } catch {
    // One ref moved between the scan and the transaction; the others are still safe to drop.
    let deleted = 0
    for (const { ref, oid } of dangling) {
      try {
        await gitExecFileAsync(['update-ref', '-d', ref, oid], execOptions)
        deleted += 1
      } catch {
        // Another writer owns this ref now; leave it alone.
      }
    }
    return deleted
  }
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
