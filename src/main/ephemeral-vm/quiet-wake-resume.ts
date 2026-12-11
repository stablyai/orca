// The window's `ephemeralVm:resumeWorkspace`: Orca Cloud's intent (quiet) wakes and open claims
// around the runtime's single VM wake path. Kept apart from ipc/runtime.ts for its line budget.
import type {
  EphemeralVmRuntimeRecord,
  EphemeralVmWorkspaceLifecycleResult
} from '../../shared/remote-runtime/ephemeral-vm-store/ephemeral-vm-runtimes'
import {
  claimQuietWake,
  endQuietWake,
  markQuietWake,
  noteQuietWakeWoke,
  takeQuietWakeResumed
} from './quiet-wakes'

export type ResumeWorkspaceArgs = { workspaceId: string; quiet?: boolean; claimOnly?: boolean }

export async function resumeWorkspaceWithQuietWakes(
  args: ResumeWorkspaceArgs,
  wake: (workspaceId: string) => Promise<EphemeralVmRuntimeRecord | null>
): Promise<EphemeralVmWorkspaceLifecycleResult> {
  // An intent wake fails without a trace; an open (no `quiet`) claims any such wake in flight.
  if (args.claimOnly === true) {
    // The window opened (or is showing) this workspace: never sleep it as unopened. No wake.
    claimQuietWake(args.workspaceId)
    return { ok: true, runtime: null }
  }
  if (args.quiet === true) {
    markQuietWake(args.workspaceId)
  } else {
    claimQuietWake(args.workspaceId)
  }
  const { toWorkspaceLifecycleResult } = await import('./workspace-lifecycle-result')
  const result = await toWorkspaceLifecycleResult(() => wake(args.workspaceId))
  if (args.quiet !== true) {
    return result
  }
  // A VM already up (or recorded so) resumes nothing: no wake to count, no short idle window.
  const resumed = takeQuietWakeResumed(args.workspaceId)
  if (result.ok && resumed) {
    noteQuietWakeWoke(args.workspaceId)
  }
  endQuietWake(args.workspaceId)
  return result.ok ? { ...result, resumed } : result
}
