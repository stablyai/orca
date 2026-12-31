import { useAppStore } from '@/store/index'
import { isPtyDetachedFromWindow } from '@/runtime/window-ownership/pty-ownership-release-hold'
import { ownWorkspaceValues } from '@/lib/workspace/ownership/own-workspace-entries'
import { recordRendererCrashBreadcrumb } from '@/diagnostics/crash-reporting/crash-breadcrumb-recorder'
import { locateTerminalTab } from '@/store/terminals/ownership/terminal-tab-location'
import {
  admitTerminalRecoveryRemount,
  captureTabRecoveryGeneration,
  readTerminalRecoveryOutcome,
  type TerminalRecoveryDecline,
  type TerminalRecoveryRemountRequest,
  type TerminalRecoveryRemountResult,
  type TerminalRecoverySettlement,
  type TerminalRecoveryTrigger
} from '@/store/terminals/pty/terminal-tab-recovery-ledger'

import { isRemoteExecutionHostPtyId } from '#shared/execution-host/remote-execution-host-pty-id'
import type { TerminalPaneRecoveryReason } from '#shared/workspace-layout/terminal-tab-types'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { armTerminalInputQuarantine } from '../../input/terminal-input-quarantine'
import {
  holdKeysWhilePaneRemounts,
  tabTerminalHasKeyboard
} from '../../input/keys-while-pane-remounts'
import { notifyTerminalInputNotSent } from '../../input/terminal-input-not-sent-notice'
import { setHostReconnectHandlers } from '../../pty-transport/delivery/pty-dispatcher'
import {
  noteRemountPending,
  offerManualRecovery,
  offerStartRetry,
  withdrawManualRecovery,
  withdrawStartRetry
} from './manual-recovery-offer'

// Renderer death can leave the PTY alive; remount rebuilds xterm and reattaches/replays without restarting the shell (#2836, #8104). Store budget/epoch on the durable tab row, with only concrete xterm registration module-local.

type RecoveryRequest = {
  tabId: string
  ptyId: string | null
  ptyIds?: readonly string[]
  reason: TerminalPaneRecoveryReason
  /** Identifies the tab recovery epoch making the request. A successful
   *  recovery must immediately invalidate every pre-remount request. */
  terminalRecoveryGeneration?: number
  /** Identifies the concrete mounted xterm making the request. Disposal
   *  invalidates delayed work even when the tab's recovery epoch is unchanged. */
  terminalRecoveryInstanceId?: number
  /** Defaults to 'automatic'. 'user' marks one Reconnect click on the capped-recovery banner. */
  trigger?: TerminalRecoveryTrigger
  /** Remote input-undeliverable recovery needs owner-proven liveness; local unknowns cannot permit disconnected churn. Live owner write rejection already proves contact and skips this gate. */
  requireAuthoritativeLiveness?: boolean
  /** Write rejection can mean a fresh replacement shell; only that uncertainty permits quarantining an interrupted command suffix. Same-shell recovery must preserve typing. */
  endpointReplaced?: boolean
  /** Read just before an endpoint-replaced remount: some pane holds input its host never
   *  applied, which the remount discards. */
  hasUndeliveredInput?: () => boolean
  /** Nothing started since, so a Retry click may start the pane again once automatic recovery gave up. */
  startRetryable?: () => boolean
}

/** One mounted pane's attach to a restarted backend. `attach` resolves false when the pane needs a new view. */
export type InPlaceReattach = { ptyId: string; attach: () => Promise<boolean> }

type ActiveRecoveryInstance = {
  tabId: string
  paneKey: string
  cappedRequest: RecoveryRequest | null
  reattachInterrupted?: boolean
  hostReconnectBlocked?: () => boolean
  reattachInPlace?: () => InPlaceReattach | null
}

/** Mounted xterms; a pane at the cap keeps its latest declined request, set before its liveness probe, for the banner's Reconnect. */
const activeRecoveryInstances = new Map<number, ActiveRecoveryInstance>()
const pendingRetryByTabId = new Map<
  string,
  {
    timer: ReturnType<typeof setTimeout>
    requestsByInstanceId: Map<number | undefined, RecoveryRequest>
  }
>()
let nextTerminalRecoveryInstanceId = 0

function toRemountRequest(request: RecoveryRequest, now: number): TerminalRecoveryRemountRequest {
  return {
    reason: request.reason,
    trigger: request.trigger ?? 'automatic',
    ...(request.terminalRecoveryGeneration === undefined
      ? {}
      : { generation: request.terminalRecoveryGeneration }),
    now
  }
}

function shouldScheduleRecoveryRetry(
  request: RecoveryRequest,
  decline: TerminalRecoveryDecline
): decline is Extract<TerminalRecoveryDecline, { retryInMs: number }> {
  if (decline.declinedBy === 'cooldown') {
    return request.terminalRecoveryGeneration !== undefined
  }
  if (decline.declinedBy === 'unsettled') {
    // Aged pending permits another bounded attempt because some fresh-spawn panes never report an outcome.
    return request.terminalRecoveryGeneration !== undefined
  }
  if (decline.declinedBy === 'window-cap') {
    // Why: a host that keeps contradicting itself must stop at the cap and leave the pane ended.
    return (
      request.reason !== 'reattach-unverifiable' && request.reason !== 'host-rebound-exited-pane'
    )
  }
  // Settled failure schedules no timer; only a new trigger can reopen it without recreating the loop.
  return false
}

export function captureTerminalPaneRecoveryGeneration(tabId: string): number {
  const state = useAppStore.getState()
  return captureTabRecoveryGeneration(locateTerminalTab(state.tabsByWorktree, tabId)?.tab)
}

export function registerTerminalPaneRecoveryInstance(
  tabId: string,
  leafId: string
): {
  id: number
  withdrawManualOffer: () => void
  markReattachInterrupted: () => void
  setHostReconnectGuard: (blocked: (() => boolean) | undefined) => void
  setReattachInPlace: (reattach: () => InPlaceReattach | null) => void
  unregister: () => void
} {
  const id = ++nextTerminalRecoveryInstanceId
  const paneKey = makePaneKey(tabId, leafId)
  const entry: ActiveRecoveryInstance = { tabId, paneKey, cappedRequest: null }
  activeRecoveryInstances.set(id, entry)
  return {
    id,
    withdrawManualOffer: () => withdrawCappedRequest(id),
    markReattachInterrupted: () => {
      entry.reattachInterrupted = true
    },
    setHostReconnectGuard: (blocked) => {
      entry.hostReconnectBlocked = blocked
    },
    setReattachInPlace: (reattach) => {
      entry.reattachInPlace = reattach
    },
    unregister: () => {
      activeRecoveryInstances.delete(id)
      withdrawManualRecovery(paneKey, id)
      withdrawStartRetry(tabId)
      const pendingRetry = pendingRetryByTabId.get(tabId)
      pendingRetry?.requestsByInstanceId.delete(id)
      if (pendingRetry?.requestsByInstanceId.size === 0) {
        cancelPendingRecoveryRetry(tabId)
      }
      // Only closing the tab drops its row-ledger budget; pane-disposal release previously erased every remount’s cost (b5cfc6ca).
    }
  }
}

function isCurrentTerminalRecoveryRequest(request: RecoveryRequest): boolean {
  return (
    (request.terminalRecoveryGeneration === undefined ||
      request.terminalRecoveryGeneration ===
        captureTerminalPaneRecoveryGeneration(request.tabId)) &&
    (request.terminalRecoveryInstanceId === undefined ||
      activeRecoveryInstances.has(request.terminalRecoveryInstanceId))
  )
}

/** The requesting xterm is still mounted and, for a Reconnect click, its offer still stands. */
function isRequestingPaneStillWaiting(request: RecoveryRequest): boolean {
  if (request.terminalRecoveryInstanceId === undefined) {
    return true
  }
  const instance = activeRecoveryInstances.get(request.terminalRecoveryInstanceId)
  return instance !== undefined && (request.trigger !== 'user' || instance.cappedRequest !== null)
}

function scheduleRecoveryRetry(request: RecoveryRequest, delayMs: number): void {
  if (!isCurrentTerminalRecoveryRequest(request)) {
    return
  }
  noteRemountPending(request.tabId, true)
  const pendingRetry = pendingRetryByTabId.get(request.tabId)
  if (pendingRetry) {
    // Deduplicate per concrete xterm; a sibling’s disposal cannot cancel another pane’s heal.
    pendingRetry.requestsByInstanceId.set(request.terminalRecoveryInstanceId, request)
    return
  }
  const requestsByInstanceId = new Map<number | undefined, RecoveryRequest>([
    [request.terminalRecoveryInstanceId, request]
  ])
  const timer = setTimeout(
    () => {
      pendingRetryByTabId.delete(request.tabId)
      noteRemountPending(request.tabId, false)
      const currentRequests = [...requestsByInstanceId.values()].filter(
        isCurrentTerminalRecoveryRequest
      )
      if (currentRequests.length === 0) {
        return
      }
      // Start sibling probes independently; one hung probe cannot block a certified-dead renderer’s recovery.
      void Promise.all(
        currentRequests.map((currentRequest) => requestTerminalPaneRecovery(currentRequest))
      )
    },
    Math.max(delayMs, 1_000)
  )
  pendingRetryByTabId.set(request.tabId, {
    timer,
    requestsByInstanceId
  })
}

function cancelPendingRecoveryRetry(tabId: string): void {
  const pendingRetry = pendingRetryByTabId.get(tabId)
  if (pendingRetry !== undefined) {
    clearTimeout(pendingRetry.timer)
    pendingRetryByTabId.delete(tabId)
    noteRemountPending(tabId, false)
  }
}

/** Asked only for 'input-undeliverable': owner write rejection already proves contact, and local probes cannot speak for its PTY IDs. */
async function livenessPermitsInputRecovery(request: RecoveryRequest): Promise<boolean> {
  const ids = request.ptyIds ?? (request.ptyId ? [request.ptyId] : [])
  for (const id of ids) {
    try {
      const live = await window.api.pty.hasPty(id)
      if (live !== false && (live === true || !request.requireAuthoritativeLiveness)) {
        return true
      }
    } catch {
      if (!request.requireAuthoritativeLiveness) {
        return true
      }
    }
  }
  return false
}

async function offerManualRecoveryPastCap(request: RecoveryRequest): Promise<void> {
  const instanceId = request.terminalRecoveryInstanceId
  const instance = instanceId === undefined ? undefined : activeRecoveryInstances.get(instanceId)
  const needsProbe = request.reason === 'input-undeliverable'
  // Why: every key typed into a capped pane declines again; one probe or offer covers them all.
  if (instanceId === undefined || !instance || (needsProbe && instance.cappedRequest)) {
    return
  }
  instance.cappedRequest = request
  if (needsProbe) {
    const permitted = await livenessPermitsInputRecovery(request)
    // Why: the probe may outlive this xterm, or the pane may have rebound meanwhile.
    if (instance.cappedRequest !== request || !isCurrentTerminalRecoveryRequest(request)) {
      return
    }
    if (!permitted) {
      instance.cappedRequest = null
      return
    }
  }
  offerManualRecovery(instance.paneKey, instanceId)
}

function withdrawCappedRequest(instanceId: number | undefined): void {
  const instance = instanceId === undefined ? undefined : activeRecoveryInstances.get(instanceId)
  if (instanceId !== undefined && instance?.cappedRequest) {
    instance.cappedRequest = null
    withdrawManualRecovery(instance.paneKey, instanceId)
  }
}

/** One user click past the cap: one remount, under the declined request's own checks. */
export async function reconnectCappedTerminalPane(instanceId: number): Promise<boolean> {
  const request = activeRecoveryInstances.get(instanceId)?.cappedRequest
  return request ? requestTerminalPaneRecovery({ ...request, trigger: 'user' }) : false
}

function handleDeclinedRecovery(request: RecoveryRequest, decline: TerminalRecoveryDecline): false {
  // Why: a click buys one remount, so it never becomes a scheduled one.
  if (request.trigger === 'user') {
    return false
  }
  if (decline.declinedBy === 'window-cap') {
    // Cap firing means the outcome gate admitted a loop; preserve that diagnostic signal.
    recordRendererCrashBreadcrumb('terminal_pane_recovery_window_cap', {
      tabId: request.tabId,
      reason: request.reason
    })
    void offerManualRecoveryPastCap(request)
  }
  if (shouldScheduleRecoveryRetry(request, decline)) {
    scheduleRecoveryRetry(request, decline.retryInMs)
  } else if (decline.declinedBy === 'settled-failure' && request.startRetryable?.()) {
    offerStartRetry(request.tabId)
  }
  return false
}

/** Remount over the existing PTY and return whether requested. Probe input-undeliverable first so dead-session teardown owns actual process death; owner-certified write rejection needs no local probe. */
export async function requestTerminalPaneRecovery(request: RecoveryRequest): Promise<boolean> {
  if (!isRequestingPaneStillWaiting(request)) {
    return false
  }
  const state = useAppStore.getState()
  const tab = locateTerminalTab(state.tabsByWorktree, request.tabId)?.tab
  // A terminal-backed tab is intentionally hidden while native chat owns the
  // provider. Late xterm callbacks from that hidden surface must not remount
  // the tab and race the handoff's owner transition.
  //
  // Both indices, deliberately. The row is now the durable record (viewMode
  // persists on it, and the local toggles patch it in the same set() as the
  // unified tab), but a session written before that lives on disk with viewMode
  // only on the unified tab, so the row reads undefined on the first load after
  // upgrade. More generally this is a disjunction over two partly-redundant
  // sources for a SAFETY check: a hole in either index errs toward refusing a
  // heal on a hidden surface, never toward remounting a chat-owned one.
  if (isChatOwnedTab(request.tabId, tab)) {
    return false
  }
  // Fail before probing, then recheck authoritative admission inside the store write.
  const admission = admitTerminalRecoveryRemount(tab, toRemountRequest(request, Date.now()))
  if (!admission.admitted) {
    if (admission.declinedBy === 'stale-generation') {
      return false
    }
    // Let missing tabs reach the store call that records remount-unavailable evidence.
    if (admission.declinedBy !== 'tab-missing') {
      return handleDeclinedRecovery(request, admission)
    }
  }
  if (request.reason === 'input-undeliverable' && !(await livenessPermitsInputRecovery(request))) {
    if (request.trigger === 'user') {
      withdrawCappedRequest(request.terminalRecoveryInstanceId)
    }
    return false
  }
  // Why: the pane may have detached or healed during the probe, and the remount rebuilds its siblings.
  if (!isRequestingPaneStillWaiting(request)) {
    return false
  }
  // Why before the remount: it retires the transports that know what was typed.
  const undeliveredInput = request.endpointReplaced && request.hasUndeliveredInput?.() === true
  const hadKeyboard =
    request.trigger === 'backend-restarted' && tabTerminalHasKeyboard(request.tabId)
  let result: TerminalRecoveryRemountResult
  try {
    result = useAppStore
      .getState()
      .remountTerminalTabForRecovery(request.tabId, toRemountRequest(request, Date.now()))
  } catch {
    // Best-effort timer/write-callback recovery must not throw; breadcrumb failures because unconsumed budgets can retry each cooldown.
    recordRendererCrashBreadcrumb('terminal_pane_recovery_failed', {
      tabId: request.tabId,
      reason: request.reason
    })
    return false
  }
  if (!result.remounted) {
    if (result.declinedBy === 'tab-missing') {
      // Vanished tabs cannot recover, but retain evidence that a certified-dead pane requested it.
      recordRendererCrashBreadcrumb('terminal_pane_recovery_remount_unavailable', {
        tabId: request.tabId,
        reason: request.reason
      })
      return false
    }
    return result.declinedBy === 'stale-generation'
      ? false
      : handleDeclinedRecovery(request, result)
  }
  // Tab remount replaces every xterm; cancel retries that would remount healthy replacements.
  cancelPendingRecoveryRetry(request.tabId)
  if (hadKeyboard) {
    holdKeysWhilePaneRemounts(request.tabId, request.ptyId)
  }
  if (request.endpointReplaced) {
    // Arm quarantine only after confirmed remount or a refused recovery would suppress valid input.
    armTerminalInputQuarantine(request.tabId)
    if (undeliveredInput) {
      notifyTerminalInputNotSent(request.tabId)
    }
  }
  // Warn for routine successful daemon-death recovery; error would flood logs, while breadcrumbs carry diagnosis (STA-2373).
  console.warn(
    `[terminal] recovering pane tab ${request.tabId} — ${request.reason} with a live PTY (${request.ptyId ?? 'unbound'}); remounting to rebuild the renderer`
  )
  recordRendererCrashBreadcrumb('terminal_pane_recovery_remount', {
    tabId: request.tabId,
    reason: request.reason
  })
  return true
}

/** Settle the captured epoch only while current; reuse SSH retry outcomes so both ledgers settle from the same call sites. */
export function settleTerminalPaneRecovery(
  tabId: string,
  generation: number | undefined,
  outcome: 'success' | 'failed' | 'timed-out' | 'superseded',
  settlement?: TerminalRecoverySettlement
): void {
  if (generation === undefined) {
    return
  }
  useAppStore.getState().settleTerminalTabRecovery?.(tabId, generation, outcome, settlement)
}

export function notifyDroppedReconnectInput(droppedInputPtyIds: readonly string[]): void {
  if (droppedInputPtyIds.length === 0) {
    return
  }
  const {
    tabsByWorktree = {},
    ptyIdsByTabId = {},
    terminalLayoutsByTabId = {}
  } = useAppStore.getState()
  const dropped = new Set(droppedInputPtyIds)
  for (const tab of ownWorkspaceValues(tabsByWorktree).flat()) {
    let lost = tab.ptyId ? dropped.delete(tab.ptyId) : false
    for (const id of ptyIdsByTabId[tab.id] ?? []) {
      lost = dropped.delete(id) || lost
    }
    const byLeaf = terminalLayoutsByTabId[tab.id]?.ptyIdsByLeafId
    for (const id of byLeaf ? Object.values(byLeaf) : []) {
      if (id) {
        lost = dropped.delete(id) || lost
      }
    }
    if (lost) {
      notifyTerminalInputNotSent(tab.id)
    }
  }
  for (const id of dropped) {
    if (isPtyDetachedFromWindow(id)) {
      notifyTerminalInputNotSent(id)
    }
  }
}

function isChatOwnedTab(tabId: string, tab: { viewMode?: string } | undefined): boolean {
  return tab?.viewMode === 'chat' || useAppStore.getState().getTab?.(tabId)?.viewMode === 'chat'
}

/** Attaches every pane of the tab in its current view; null when one of them needs a new view. */
function reattachTabInPlace(tabId: string, rebuild: (instanceId: number) => void): string[] | null {
  const panes: { instanceId: number; pane: InPlaceReattach }[] = []
  for (const [instanceId, entry] of activeRecoveryInstances) {
    if (entry.tabId !== tabId || entry.hostReconnectBlocked?.() === true) {
      continue
    }
    const pane = entry.reattachInPlace?.()
    if (!pane) {
      return null
    }
    panes.push({ instanceId, pane })
  }
  for (const { instanceId, pane } of panes) {
    void pane.attach().then((kept) => {
      if (!kept) {
        rebuild(instanceId)
      }
    })
  }
  return panes.map(({ pane }) => pane.ptyId)
}

/** Serves each eligible local mounted tab again after a backend restart: in place, or with a new view. Returns the terminals attached in place. */
export function recoverMountedTerminalTabsAfterHostReconnect(): ReadonlySet<string> {
  const attaching = new Set<string>()
  const {
    tabsByWorktree = {},
    ptyIdsByTabId = {},
    terminalLayoutsByTabId = {}
  } = useAppStore.getState()
  const now = Date.now()
  const candidates = new Map<string, number>()
  for (const [instanceId, entry] of activeRecoveryInstances) {
    if (entry.hostReconnectBlocked?.() === true) {
      continue
    }
    // A split with an interrupted attach needs the normal restore path even if every shell exited.
    if (entry.reattachInterrupted || !candidates.has(entry.tabId)) {
      candidates.set(entry.tabId, instanceId)
    }
  }
  for (const [tabId, instanceId] of candidates) {
    const interrupted = activeRecoveryInstances.get(instanceId)?.reattachInterrupted
    const tab = locateTerminalTab(tabsByWorktree, tabId)?.tab
    if (!tab) {
      continue
    }
    const byLeaf = terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId
    const allIds = new Set(
      [...(ptyIdsByTabId[tabId] ?? []), ...(byLeaf ? Object.values(byLeaf) : []), tab.ptyId].filter(
        (id): id is string => Boolean(id)
      )
    )
    const localIds = [...allIds].filter((id) => !isRemoteExecutionHostPtyId(id))
    const outcome = allIds.size === 0 ? readTerminalRecoveryOutcome(tab, now) : null
    if (
      (allIds.size > 0 && localIds.length === 0) ||
      (allIds.size === 0 &&
        outcome !== 'pending' &&
        outcome !== 'failed' &&
        outcome !== 'timed-out')
    ) {
      continue
    }
    const request: RecoveryRequest = {
      tabId,
      ptyId: localIds[0] ?? null,
      ...(localIds.length > 1 ? { ptyIds: localIds } : {}),
      reason:
        localIds.length > 0 && !interrupted ? 'input-undeliverable' : 'spawn-left-pane-unbound',
      trigger: 'backend-restarted',
      terminalRecoveryGeneration: captureTerminalPaneRecoveryGeneration(tabId),
      terminalRecoveryInstanceId: instanceId
    }
    const kept =
      localIds.length > 0 && !interrupted && !isChatOwnedTab(tabId, tab)
        ? reattachTabInPlace(
            tabId,
            // The attach already answered for the shell; a liveness probe would keep the dead view.
            (paneInstanceId) =>
              void requestTerminalPaneRecovery({
                ...request,
                reason: 'spawn-left-pane-unbound',
                terminalRecoveryInstanceId: paneInstanceId
              })
          )
        : null
    if (kept) {
      kept.forEach((id) => attaching.add(id))
    } else {
      void requestTerminalPaneRecovery(request)
    }
  }
  return attaching
}

setHostReconnectHandlers({
  onDroppedInput: notifyDroppedReconnectInput,
  onReconnected: recoverMountedTerminalTabsAfterHostReconnect
})
