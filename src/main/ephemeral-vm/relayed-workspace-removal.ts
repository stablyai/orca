import {
  isProvisionedRootRuntime,
  needsVmForCommitRecovery
} from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-workspace-owner'
import type { EphemeralVmRuntimeRecord } from '#shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import { isPlainRecord } from '#shared/validation/plain-record'
import { ARCHIVE_HOOK_FAILED_REMOVAL_CODE } from '#shared/worktree/removal/archive-hook-removal-gate'
import { WORKTREE_PREFLIGHT_REFUSAL } from '#shared/worktree/removal/removal'

type MatchesHost = (runtime: EphemeralVmRuntimeRecord) => boolean
const pending = new Set<{ userDataPath: string; matches: MatchesHost }>()

export function hasPendingRelayedRemoval(
  userDataPath: string,
  runtime: EphemeralVmRuntimeRecord
): boolean {
  if (isProvisionedRootRuntime(runtime)) {
    return false
  }
  for (const entry of pending) {
    if (entry.userDataPath === userDataPath && entry.matches(runtime)) {
      return true
    }
  }
  return false
}

// A sibling can disappear from the VM's listing before its recovery result reaches the desktop.
export function trackRelayedRemoval(
  userDataPath: string,
  environmentId: string,
  sshTargetId: string | undefined,
  retainHost: (path: string, matches: MatchesHost) => void
): (reply: unknown) => void {
  // Older VM records only know the SSH target of their managed server.
  const matches: MatchesHost = (runtime) =>
    runtime.runtimeEnvironmentId !== undefined
      ? runtime.runtimeEnvironmentId === environmentId
      : sshTargetId !== undefined && runtime.sshTargetId === sshTargetId
  const entry = { userDataPath, matches }
  pending.add(entry)
  let settled = false
  return (reply) => {
    if (settled) {
      return
    }
    settled = true
    const refused = isPlainRecord(reply) && reply.ok === false
    const failure = refused && isPlainRecord(reply.error) ? reply.error : undefined
    const details = isPlainRecord(failure?.data) ? failure.data : undefined
    const result = isPlainRecord(reply) && reply.ok === true ? reply.result : undefined
    const retain = refused
      ? needsVmForCommitRecovery(details) ||
        failure?.code === ARCHIVE_HOOK_FAILED_REMOVAL_CODE ||
        (failure?.code === 'runtime_error' && details?.kind !== WORKTREE_PREFLIGHT_REFUSAL)
      : !isPlainRecord(result) ||
        (result.removed !== true && result.replacementCheckoutAtPath !== true) ||
        needsVmForCommitRecovery(result)
    if (retain) {
      try {
        retainHost(userDataPath, matches)
      } catch (error) {
        // Keep the in-process hold if the durable write fails.
        console.warn('[vm] Could not record commit recovery after relayed removal', error)
        return
      }
    }
    pending.delete(entry)
  }
}
