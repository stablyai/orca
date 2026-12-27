// A main-owned pane's view attaches to the terminal main started; it never starts one.
import type { IpcMainInvokeEvent } from 'electron'
import { formatTerminalStartFailure } from '../../../../shared/terminal/pty/lifecycle/terminal-start-failure'
import { PANE_NOT_LIVE_ERROR } from '../../../../shared/terminal/pty/lifecycle/pane-attach-only-view'
import {
  parsePaneAttachRequest,
  type PaneAttachMiss,
  type PaneAttachReply
} from '../../../../shared/terminal/pty/lifecycle/pane-attach-reply'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import { resolvePtyExecutionHost } from '../../../providers/pty/registry'
import { isClosedPaneRefusal } from '../../../../shared/workspace-layout/closed-pane-spawn-refusal'
import { attachViewAfterHiddenStart } from '../pane/attach-only-view'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import { spawnWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { errorMessage } from '../../../../shared/errors/error-message'
import { getPtyHostBindings } from '../pty-host-bindings'
import { resolveStablePaneOwner } from '../pane/stable-owner'
import { resolveEarlyPaneKey } from '../pane/spawn-pane-coordinates'
import { runPtyIpcSpawn } from './spawn-run'
import type { PtySpawnIpcDeps } from './spawn-types'

const PANE_OWNER_CHANGED_ERROR = 'terminal_pane_owner_changed'

export function mayAttachPty(
  deps: PtySpawnIpcDeps,
  event: IpcMainInvokeEvent | undefined,
  id: string,
  pane: Parameters<typeof resolveEarlyPaneKey>[0]
): boolean {
  const holders = deps.ptyWindowHolders
  if (!event || !holders) {
    return true
  }
  if (!holders.resolveSlotForSender(event.sender)) {
    return false
  }
  const ownership = deps.runtime?.windowOwnership
  // Before the first bind, the main delivery slot says nothing about who owns a saved pane.
  if (
    ownership &&
    !ownership.hasPtyBinding(id) &&
    holders.resolveSlot(id) === holders.getDefaultSlot()
  ) {
    const target = spawnWorktreeTarget(pane.worktreeId, pane.connectionId)
    const owner = resolveStablePaneOwner(
      deps.runtime,
      deps.store,
      resolveEarlyPaneKey(pane),
      pane.worktreeId,
      pane.connectionId
    )
    if (target && owner?.ptyId === id) {
      const ws = workspaceIdentityOf(target.hostId, target.id)
      return (
        getPtyHostBindings().windowKeyOfSender?.(event.sender) ===
        ownership.groups.ownerOfTab(ws, owner.tabId)
      )
    }
  }
  return holders.isHoldingOrUnheldFullWindowEvent(event, id)
}

export async function attachPaneView(
  deps: PtySpawnIpcDeps,
  raw: unknown,
  event?: IpcMainInvokeEvent
): Promise<PaneAttachReply<PtySpawnResult>> {
  const request = parsePaneAttachRequest(raw)
  if (!request || !deps.runtime) {
    throw new Error('pane_attach_request_invalid')
  }
  if (
    event &&
    deps.ptyWindowHolders &&
    deps.ptyWindowHolders.resolveSlotForSender(event.sender) === null
  ) {
    return { state: 'unknown' }
  }
  await deps.getLocalPtyProviderStartupPromise?.()
  const { worktreeId, tabId, leafId, cols, rows, initiallyHidden } = request
  // Waits for any start of the pane in main, so the attach is ordered after it, never a frame.
  const pane = { worktreeId, tabId, leafId }
  const mayAttach = (id: string) => mayAttachPty(deps, event, id, pane)
  let found = await deps.runtime.parts.mobileTerminals.settledPaneForAttach(pane)
  if (found.ptyId === null || (found.ptyId && !mayAttach(found.ptyId))) {
    return { state: 'unknown' }
  }
  if (found.ptyId && found.start?.status !== 'exited') {
    const sessionId = found.ptyId
    const ready = deps.getLocalPtyStartupPromise(resolvePtyExecutionHost(sessionId))
    if (ready) {
      await ready
      found = await deps.runtime.parts.mobileTerminals.settledPaneForAttach(pane)
      if (found.ptyId !== sessionId || !mayAttach(sessionId)) {
        return { state: 'unknown' }
      }
    }
  }
  const start = found.start
  // A main-retained exited pane stays exited until an explicit Restart; skip futile attach attempts.
  if (start?.status === 'exited') {
    return {
      state: 'exited',
      ...(start.exitCode !== undefined ? { exitCode: start.exitCode } : {})
    }
  }
  if (found.ptyId) {
    const sessionId = found.ptyId
    const attach = (): Promise<PtySpawnResult> =>
      runPtyIpcSpawn(
        deps,
        {
          cols,
          rows,
          worktreeId,
          tabId,
          leafId,
          sessionId,
          attachOnlyView: true,
          ...(initiallyHidden ? { initiallyHidden } : {})
        },
        undefined,
        mayAttach
      )
    try {
      const terminal = initiallyHidden
        ? await attach()
        : await attachViewAfterHiddenStart(
            sessionId,
            deps.transitionSpawnHiddenRendererPtyDeliveryState,
            attach
          )
      // It exited while the view registered: the same answer as a terminal already gone.
      return deps.runtime.parts.launches.isAttachedTerminalLive(terminal.id)
        ? { state: 'attached', terminal }
        : { state: 'exited' }
    } catch (error) {
      const miss = attachRaceMiss(error)
      if (miss) {
        return miss
      }
      if (!(error instanceof Error && error.message === PANE_NOT_LIVE_ERROR)) {
        const message = formatTerminalStartFailure(error)
        throw message ? new Error(message) : error
      }
    }
  }
  if (start && (start.status === 'held' || start.status === 'failed')) {
    return { state: start.status, ...(start.reason ? { reason: start.reason } : {}) }
  }
  if (found.consumed) {
    return { state: 'exited' }
  }
  // A slept pane (its terminal stopped, its record kept): the view asks main to wake it.
  if (start?.status === 'sleeping' || found.resumable || found.ptyId) {
    return { state: 'sleeping' }
  }
  return { state: 'unstarted' }
}

/** A close or another owner's start that won the race with this attach: an answer, not an error. */
function attachRaceMiss(error: unknown): PaneAttachMiss | null {
  const message = errorMessage(error)
  if (isClosedPaneRefusal(message)) {
    return { state: 'unknown' }
  }
  // The view attaches to the winner once main's frame binds it.
  return message.includes(PANE_OWNER_CHANGED_ERROR) ? { state: 'unstarted' } : null
}
