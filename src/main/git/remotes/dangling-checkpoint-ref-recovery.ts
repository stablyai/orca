import { CHECKPOINT_REFS_PREFIX } from '../../native-chat/checkpoints/git-checkpoint-env'
import { errorMessage } from '#shared/errors/error-message'
import { gitExecFileAsync } from '../command-runner/git-exec-file'
import { offlineGitEnv } from '../command-runner/git-environment/git-process-env'
import {
  gitOptionsForWorktree,
  type GitRuntimeOptions
} from '../command-runner/git-runtime-options'

const CHECKPOINT_REF_PREFIX = `${CHECKPOINT_REFS_PREFIX}/`
const DANGLING_CHECKPOINT_REF_PATTERNS = [
  /bad object refs\/orca\/checkpoints\//i,
  /refs\/orca\/checkpoints\/\S+ does not point to a valid object/i
]

/** Whether Git refused an operation because an Orca checkpoint ref points at a missing object. */
export function isDanglingCheckpointRefFailure(error: unknown): boolean {
  const message = errorMessage(error)
  return DANGLING_CHECKPOINT_REF_PATTERNS.some((pattern) => pattern.test(message))
}

async function isPartialClone(
  execOptions: ReturnType<typeof gitOptionsForWorktree>
): Promise<boolean> {
  try {
    const { stdout } = await gitExecFileAsync(
      ['config', '--get-regexp', '^(remote\\..*\\.promisor|extensions\\.partialclone.*)$'],
      execOptions
    )
    for (const line of stdout.split(/\r?\n/)) {
      const separator = line.indexOf(' ')
      if (separator === -1) {
        continue
      }
      const key = line.slice(0, separator)
      const value = line
        .slice(separator + 1)
        .trim()
        .toLowerCase()
      if (key.startsWith('extensions.partialclone')) {
        return true
      }
      if (key.endsWith('.promisor') && !/^(?:false|no|off|0)$/.test(value)) {
        return true
      }
    }
    return false
  } catch (error) {
    // Exit 1 means no matching key; any other failure is not proof the repo is complete.
    const code = (error as { code?: unknown }).code
    return code !== 1 && code !== '1'
  }
}

/** Drop only checkpoint refs whose object is already gone; valid rewind points stay. */
export async function pruneDanglingCheckpointRefs(
  worktreePath: string,
  options: GitRuntimeOptions
): Promise<number> {
  const execOptions = gitOptionsForWorktree(worktreePath, options)
  if (await isPartialClone(execOptions)) {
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
    await gitExecFileAsync(['update-ref', '--no-deref', '--stdin', '-z'], {
      ...execOptions,
      stdin: dangling.map(({ ref, oid }) => `delete ${ref}\0${oid}\0`).join('')
    })
    return dangling.length
  } catch {
    // One ref moved between the scan and the transaction; the others are still safe to drop.
    let deleted = 0
    for (const { ref, oid } of dangling) {
      try {
        await gitExecFileAsync(['update-ref', '--no-deref', '-d', ref, oid], execOptions)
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
