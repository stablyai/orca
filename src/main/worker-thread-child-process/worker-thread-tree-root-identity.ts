import type { ChildProcess } from 'node:child_process'
import type * as WindowsProcessTable from '../windows/windows-process-table'
import type { WorkerThreadChildSpec } from './worker-thread-child-process-protocol'

/** Throws unless `target` still names the tree root the caller asked to kill. */
export function assertTreeRootUnchanged(
  target: NonNullable<WorkerThreadChildSpec['treeRoot']>,
  root: Pick<ChildProcess, 'pid' | 'exitCode' | 'signalCode'> | undefined,
  table: typeof WindowsProcessTable | undefined
): void {
  const { id: owner, pid, creationTimeMs, createdBefore } = target
  const born = table?.readWindowsProcessCreationTime(pid)
  const ownedRootEnded =
    owner !== undefined &&
    (!root || root.pid !== pid || root.exitCode !== null || root.signalCode !== null)
  let replaced: boolean
  if (createdBefore === undefined) {
    replaced = creationTimeMs == null ? !root : born !== creationTimeMs
  } else if (born == null) {
    // Main withdraws this launch once the root exits, so a host without creation times can still end the tree.
    replaced = table?.isWindowsProcessStartTimeAvailable() ?? false
  } else {
    replaced = born >= createdBefore
  }
  if (ownedRootEnded || replaced) {
    throw new Error('Tree root identity changed')
  }
}
