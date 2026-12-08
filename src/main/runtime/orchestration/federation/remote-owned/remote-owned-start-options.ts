// Split from remote-owned-start.ts to keep it under the max-lines limit.
import type { WorkerStartInput } from '../../../rpc/methods/orchestration/worker/start/worker-start-input'

/** The caller's options a server's start takes; this Orca's own fields, and a lineage claim the
 *  caller made itself, stay here. */
export function serverStartOptions(params: WorkerStartInput) {
  const {
    from: _from,
    run: _run,
    on: _on,
    task: _task,
    deps: _deps,
    parent: _parent,
    chatLineage: _chatLineage,
    inheritedLaunchPreferences: _inheritedLaunchPreferences,
    inheritedWorktree: _inheritedWorktree,
    ...options
  } = params
  return options
}
