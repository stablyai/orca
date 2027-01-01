import { paneSessionPartition } from '#shared/workspace-session/teammate-homes-session-partition'
import type { Store } from '../../../persistence/loading-store/store'
import type { PersistPtyBindingArgs } from '../../../persistence/loading-store/terminal-bindings/pty-binding-persistence'
import { ptyBindingIsRefused } from '../../../persistence/loading-store/terminal-bindings/pty-binding-refusals'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { PaneOwnerContentionError } from '../../../providers/pty/pane-owner-contention-error'
import { isAbsentBindingReplay, type AbsentPaneBinding } from './pane-spawn-operation'

/** Runs inside the existing durable mutation, after source/topology checks and before any bind. */
export async function persistFreshPaneBinding(
  store: Store,
  binding: PersistPtyBindingArgs,
  connectionId?: string | null,
  absentOwner?: AbsentPaneBinding
): Promise<boolean> {
  let targetChanged = false
  const hostId = paneSessionPartition(binding.worktreeId, connectionId)
  const persisted = await store.parts.ptyBindings.persistPtyBinding(() => {
    const session = store.getWorkspaceSession(hostId)
    const paneKey = makePaneKey(binding.tabId, binding.leafId)
    if (ptyBindingIsRefused(binding, session, binding.worktreeId, paneKey, [])) {
      return binding
    }
    const bound = session.terminalLayoutsByTabId[binding.tabId]?.ptyIdsByLeafId?.[binding.leafId]
    const stamp = session.terminalPtyIncarnationsByPaneKey?.[paneKey]
    if (
      bound &&
      (bound !== binding.ptyId || stamp !== binding.incarnationId) &&
      !isAbsentBindingReplay(absentOwner, bound, stamp)
    ) {
      targetChanged = true
      return null
    }
    return binding
  }, hostId)
  if (targetChanged) {
    throw new PaneOwnerContentionError()
  }
  return persisted
}
