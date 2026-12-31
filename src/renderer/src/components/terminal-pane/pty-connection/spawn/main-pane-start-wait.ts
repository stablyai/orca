// Wait for main’s terminal start and attach, or show its failure; the window cannot spawn a replacement.

import { useAppStore } from '@/store/index'
import { recordPtyConnectDiagnostic } from '../instrumentation/pty-connect-diagnostics'
import type { PaneStartStatus } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import type { PaneSessionBase } from '../pane-session-field-groups'
import { resolveTerminalTabId } from '../terminal-tab-id'
import {
  findWslDistroHoldInText,
  wslDistroHoldUserMessage
} from '#shared/remote-runtime/wsl-hosts/wsl-distro-stopped-hold'
import { wslBridgeOfflineRefusal } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { RUNTIME_IDLE_STOPPED_MESSAGE } from '#shared/remote-runtime/orcad-lifecycle/orcad-idle-stop-signal'
import { holdPaneForStoppedWslDistro } from '../../session-restore/wsl-distro/wsl-distro-stopped-hold-state'
import { parseTerminalSpawnDeferral } from '#shared/terminal/pty/admission/spawn-admission-contract'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { translate } from '@/i18n/i18n'
import {
  clearRefusedPaneSavedScreen,
  paintRefusedPaneSavedScreen,
  type SavedScreenSession
} from './refused-pane-saved-screen'

type PaneStartWait = { connects: Set<() => void>; failed: Set<(reason?: string) => void> }

const waiting = new WeakMap<object, PaneStartWait>()
// A pane's stopped-distro card, cleared when main's start of it ends.
const heldCards = new WeakMap<object, () => void>()

/** The starts this gate waits on; a sleeping or held pane starts on its first view. */
const gated = (status: PaneStartStatus | undefined): boolean =>
  status === 'starting' || status === 'resuming' || status === 'failed'

type MainPaneStartWaitSession = SavedScreenSession &
  Pick<ConnectPanePtySession, 'runtimeEnvironmentId' | 'waitTeardowns'>

/** Call connect after main’s start ends, or onFailed on its published failure. */
export function waitsForMainPaneStart(
  session: MainPaneStartWaitSession,
  connect: () => void,
  onFailed?: (reason?: string) => void
): boolean {
  const start = useAppStore.getState().terminalPaneStartsByPaneKey[session.cacheKey]
  if (!start || !gated(start.status)) {
    return false
  }
  const joined = waiting.get(session)
  if (joined) {
    // The first waiter may use this same connect, and it must stay to attach the pane.
    const addsConnect = !joined.connects.has(connect)
    joined.connects.add(connect)
    if (onFailed) {
      const leaveOnFailure = (reason?: string): void => {
        joined.failed.delete(leaveOnFailure)
        if (addsConnect) {
          joined.connects.delete(connect)
        }
        onFailed(reason)
      }
      joined.failed.add(leaveOnFailure)
      if (start.status === 'failed') {
        leaveOnFailure(start.reason)
      }
    }
    return true
  }
  const wait: PaneStartWait = { connects: new Set([connect]), failed: new Set() }
  if (onFailed) {
    wait.failed.add(onFailed)
  }
  waiting.set(session, wait)
  recordPtyConnectDiagnostic(`pane=${session.pane.id} -> WAIT FOR MAIN START (${start.status})`)
  let shown = start
  const showFailure = (): void => {
    if (shown.status === 'failed' && !session.disposed) {
      showPaneStartFailure(session, shown.reason)
      for (const failed of wait.failed) {
        failed(shown.reason)
      }
    }
  }
  showFailure()
  const unsubscribe = useAppStore.subscribe((state) => {
    const found = state.terminalPaneStartsByPaneKey[session.cacheKey]
    const next = found && gated(found.status) ? found : undefined
    if (next === shown) {
      return
    }
    clearOfflineStartFailure(session, shown.reason)
    if (next) {
      shown = next
      showFailure()
      return
    }
    // Connecting would undo a paired user's sleep; a start the host put off still needs its first view.
    if (
      found?.status === 'sleeping' &&
      session.runtimeEnvironmentId !== null &&
      !parseTerminalSpawnDeferral(found.reason ?? '')
    ) {
      shown = found
      return
    }
    // Main's start ended: the pane is bound to its terminal now, or main took it back.
    heldCards.get(session)?.()
    heldCards.delete(session)
    clearRefusedPaneSavedScreen(session)
    adoptMainBinding(session, state)
    unsubscribe()
    waiting.delete(session)
    const index = session.waitTeardowns.indexOf(unsubscribe)
    if (index !== -1) {
      session.waitTeardowns.splice(index, 1)
    }
    if (!session.disposed) {
      for (const waiter of wait.connects) {
        waiter()
      }
    }
  })
  session.waitTeardowns.push(unsubscribe)
  return true
}

/** The terminal main bound the pane to, as the pane's restore id: the connect then attaches it. */
export function adoptMainBinding(
  session: PaneSessionBase,
  state: ReturnType<typeof useAppStore.getState>
): void {
  const tabId = resolveTerminalTabId(state, session.deps.tabId)
  const leafId = session.pane.leafId
  const ptyId = state.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId?.[leafId]
  if (ptyId) {
    session.deps.restoredLeafId = leafId
    session.deps.restoredPtyIdByLeafId = { ...session.deps.restoredPtyIdByLeafId, [leafId]: ptyId }
  }
}

/** The one place a pane shows why main's start of it failed (copy the owner approved). */
export function showPaneStartFailure(
  session: MainPaneStartWaitSession,
  reason: string | undefined
): void {
  // Main publishes the code; an RPC refusal carries the sentence instead.
  const hold = reason ? (findWslDistroHoldInText(reason)?.hold ?? null) : null
  if (hold && !session.disposed && !session.runtimeEnvironmentId) {
    // Main held background work on a stopped (or unchecked) distro: the card's Start asks main to start it.
    const state = useAppStore.getState()
    const pane = {
      worktreeId: session.deps.worktreeId,
      tabId: resolveTerminalTabId(state, session.deps.tabId),
      leafId: session.pane.leafId
    }
    heldCards.get(session)?.()
    const forget = holdPaneForStoppedWslDistro(session.cacheKey, {
      ...hold,
      release: () =>
        callRuntimeRpc({ kind: 'local' }, 'layout.startWslHeldPanes', { panes: [pane] })
    })
    heldCards.set(session, forget)
    session.waitTeardowns.push(forget)
    void paintRefusedPaneSavedScreen(session)
    return
  }
  if (!session.disposed) {
    if (wslBridgeOfflineRefusal(reason)) {
      void paintRefusedPaneSavedScreen(session)
    }
    session.deps.onPtyErrorRef?.current?.(
      session.pane.id,
      // A paired host's held pane has no local Start: the sentence, which the banner localizes.
      hold ? wslDistroHoldUserMessage(hold) : startFailureMessage(reason)
    )
  }
}

function startFailureMessage(reason: string | undefined): string {
  return translate(
    'auto.components.terminal.pane.startFailedWithReason',
    'The terminal could not start: {{reason}}',
    {
      reason:
        reason ?? translate('auto.components.terminal.pane.unknownStartError', 'unknown error')
    }
  )
}

/**
 * For a pane told it was refused offline before main's status of it got here: waits for main's start
 * once that status is there, without the old error. False while there is none.
 */
export function joinsLateMainPaneStart(
  session: MainPaneStartWaitSession,
  reason: string | undefined,
  connect: () => void,
  onFailed: (reason?: string) => void
): boolean {
  if (!gated(useAppStore.getState().terminalPaneStartsByPaneKey[session.cacheKey]?.status)) {
    return false
  }
  clearOfflineStartFailure(session, reason)
  return waitsForMainPaneStart(session, connect, onFailed)
}

/** The project is back online: what refused the pane is no longer true. */
export function clearOfflineStartFailure(
  session: PaneSessionBase,
  reason: string | undefined
): void {
  if (!session.disposed && wslBridgeOfflineRefusal(reason)) {
    session.deps.onPtyErrorClearedRef?.current?.(session.pane.id, startFailureMessage(reason))
  }
}

/** Says why the pane is empty while its start waits for a host stopped idle; nothing failed. */
export function showPaneHostIdleStopped(session: PaneSessionBase, waiting: boolean): void {
  if (session.disposed) {
    return
  }
  const { onPtyErrorRef, onPtyErrorClearedRef } = session.deps
  if (waiting) {
    // The wait owns this pane's start now; a reattach refused before it must not be replayed too.
    session.transport.notifyErrorSurfaceDismissed?.(RUNTIME_IDLE_STOPPED_MESSAGE)
    onPtyErrorRef?.current?.(session.pane.id, RUNTIME_IDLE_STOPPED_MESSAGE)
  } else {
    onPtyErrorClearedRef?.current?.(session.pane.id, RUNTIME_IDLE_STOPPED_MESSAGE)
  }
}

/** Clear a previously shown main pane-start failure card (e.g. when a late start attaches). */
export function clearPaneStartFailure(session: PaneSessionBase, reason: string): void {
  if (!session.disposed) {
    session.deps.onPtyErrorClearedRef?.current?.(session.pane.id, startFailureMessage(reason))
  }
}

/** Main keeps the pane's later terminal ended: its Restart and Close stand, so nothing starts on show. */
export function replacementEnded(session: PaneSessionBase, replacedPtyId: string): boolean {
  const state = useAppStore.getState()
  const tabId = resolveTerminalTabId(state, session.deps.tabId)
  const ptyId = state.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId?.[session.pane.leafId]
  return (
    ptyId !== undefined &&
    ptyId !== replacedPtyId &&
    state.terminalPaneStartsByPaneKey[session.cacheKey]?.status === 'exited'
  )
}

/** Main's start of the pane ran its course and its terminal ended: the pane offers Restart and Close. */
export function showPaneTerminalEnded(session: PaneSessionBase): void {
  if (session.disposed) {
    return
  }
  session.deps.onPaneStartedRef?.current?.(session.pane.id)
  if (useAppStore.getState().terminalPaneStartsByPaneKey[session.cacheKey]?.status !== 'exited') {
    session.deps.onPaneProcessDied?.({
      paneId: session.pane.id,
      reason: 'ended',
      startup: null
    })
  }
}
