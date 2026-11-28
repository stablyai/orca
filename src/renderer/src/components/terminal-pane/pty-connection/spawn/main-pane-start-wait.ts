// Wait for main’s terminal start and attach, or show its failure; the window cannot spawn a replacement.

import { useAppStore } from '@/store/index'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/workspace-layout/layout-owner-switch'
import { recordPtyConnectDiagnostic } from '../instrumentation/pty-connect-diagnostics'
import type { PaneStartStatus } from '../../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { ConnectPanePtySession } from '../connect-pane-pty-session'
import { resolveTerminalTabId } from '../terminal-tab-id'
import { collectLeafIds } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import {
  findWslDistroHoldInText,
  wslDistroHoldUserMessage
} from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-stopped-hold'
import { holdPaneForStoppedWslDistro } from '../../session-restore/wsl-distro/wsl-distro-stopped-hold-state'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'

type PaneStartWait = { connects: Set<() => void>; failed: Set<() => void> }

const waiting = new WeakMap<ConnectPanePtySession, PaneStartWait>()
// A pane's stopped-distro card, cleared when main's start of it ends.
const heldCards = new WeakMap<ConnectPanePtySession, () => void>()

/** The starts this gate waits on; a sleeping or held pane starts on its first view (C1c). */
const gated = (status: PaneStartStatus | undefined): boolean =>
  status === 'starting' || status === 'resuming' || status === 'failed'

/** Call connect after main’s start ends, or onFailed on its published failure. */
export function waitsForMainPaneStart(
  session: ConnectPanePtySession,
  connect: () => void,
  onFailed?: () => void
): boolean {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return false
  }
  const start = useAppStore.getState().terminalPaneStartsByPaneKey[session.cacheKey]
  if (!start || !gated(start.status)) {
    return false
  }
  const joined = waiting.get(session)
  if (joined) {
    joined.connects.add(connect)
    if (onFailed) {
      joined.failed.add(onFailed)
      if (start.status === 'failed') {
        onFailed()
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
        failed()
      }
    }
  }
  showFailure()
  let bindingWait: ReturnType<typeof setTimeout> | null = null
  const unsubscribe = useAppStore.subscribe((state) => {
    const found = state.terminalPaneStartsByPaneKey[session.cacheKey]
    const next = found && gated(found.status) ? found : undefined
    if (next === shown) {
      return
    }
    if (next) {
      if (bindingWait) {
        clearTimeout(bindingWait)
        bindingWait = null
      }
      shown = next
      showFailure()
      return
    }
    // Main's start ended. Its binding comes in a layout frame that can trail the status; until it
    // is drawn the pane waits, or its connect would start a second terminal.
    if (!bindingDrawnOrPaneGone(session, state)) {
      bindingWait ??= setTimeout(() => finish(useAppStore.getState()), MAIN_BINDING_WAIT_MS)
      return
    }
    finish(state)
  })
  const finish = (state: ReturnType<typeof useAppStore.getState>): void => {
    if (bindingWait) {
      clearTimeout(bindingWait)
      bindingWait = null
    }
    if (waiting.get(session) !== wait) {
      return
    }
    heldCards.get(session)?.()
    heldCards.delete(session)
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
  }
  session.waitTeardowns.push(unsubscribe, () => {
    if (bindingWait) {
      clearTimeout(bindingWait)
    }
  })
  return true
}

/** How long a pane whose start main ended waits for main's binding frame before connecting anyway. */
const MAIN_BINDING_WAIT_MS = 5_000

function bindingDrawnOrPaneGone(
  session: ConnectPanePtySession,
  state: ReturnType<typeof useAppStore.getState>
): boolean {
  const layout = state.terminalLayoutsByTabId[resolveTerminalTabId(state, session.deps.tabId)]
  return (
    !layout ||
    Boolean(layout.ptyIdsByLeafId?.[session.pane.leafId]) ||
    !collectLeafIds(layout.root).includes(session.pane.leafId)
  )
}

/** The terminal main bound the pane to, as the pane's restore id: the connect then attaches it. */
export function adoptMainBinding(
  session: ConnectPanePtySession,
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
  session: ConnectPanePtySession,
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
    return
  }
  if (!session.disposed) {
    session.deps.onPtyErrorRef?.current?.(
      session.pane.id,
      // A paired host's held pane has no local Start: the sentence, which the banner localizes.
      hold
        ? wslDistroHoldUserMessage(hold)
        : `The terminal could not start: ${reason ?? 'unknown error'}`
    )
  }
}
