import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import type {
  RuntimeMobileSessionTabCloseResult,
  RuntimeSessionTabCloseReason
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { useAppStore } from '../../../store/index'
import { hasRuntimeRpcErrorCode } from '#shared/remote-runtime/rpc/runtime-rpc-error-code'
import { unwrapRuntimeRpcResult } from '../../rpc/calls/runtime-rpc-result'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import {
  clearWebSessionCloseIntent,
  makeWebSessionCloseIntentDurable,
  recordWebSessionCloseIntent
} from '../closing/web-session-close-intent'
import {
  settleWebSessionCloseReplay,
  type WebSessionCloseReplay
} from '../closing/web-session-close-replay'
import { appPairedTerminalTabCloseIntentStore } from '../closing/paired-terminal-tab-close-intent-store'
import {
  holdUndeliveredUserClose,
  isUndeliveredCloseFailure,
  scheduleWebSessionCloseReplayRelist
} from '../closing/web-session-undelivered-close'
import {
  clearWebSessionFocusIntent,
  clearWebSessionFocusIntentIfMatches,
  recordWebSessionFocusIntent
} from '../navigation/web-session-focus-intent'
import { WEB_SESSION_TAB_RPC_TIMEOUT_MS } from './web-session-tab-rpc-timeout'
import { toHostSessionTabId } from '#shared/workspace-layout/terminal-surface-id'
import { errorMessage } from '#shared/errors/error-message'
import {
  captureRuntimeEnvironmentCall,
  captureWebSessionIntentOwner,
  isWebRuntimeSessionActive,
  matchesWebSessionIntentOwner
} from '../identity/web-runtime-session-environment'
import { refreshWebRuntimeSessionTabsSnapshot } from '../inventory/web-runtime-session-snapshot'
import { isServerFrameDrawnWorkspace } from '../frame-drawn/frame-drawn-server-workspace-set'
import {
  redrawAfterKeptClose,
  showFrameDrawnTabAgain,
  whileFrameDrawnCloseIsUnanswered
} from '../closing/frame-drawn-user-close'
import { userTabCloseParams } from '../closing/web-session-user-tab-close-params'

type TabActivation = {
  worktreeId: string
  tabId: string
  environmentId?: string | null
  /** The split pane the user picked; without it the host and focus intent pick the first. */
  leafId?: string | null
  /** The local tab visible at the gesture; later navigation away cancels the deferred focus. */
  expectedCurrentLocalTabId?: string | null
  expectedPairingRevision?: number
  /** Aborts a bounded reveal's owner activation and clears its deferred focus intent. */
  signal?: AbortSignal
  focusIntentExpiresAt?: number
}

function isActivationExpired(args: {
  signal?: AbortSignal
  focusIntentExpiresAt?: number
}): boolean {
  return (
    args.signal?.aborted === true ||
    (args.focusIntentExpiresAt !== undefined && Date.now() >= args.focusIntentExpiresAt)
  )
}

export async function activateWebRuntimeSessionTab(args: TabActivation): Promise<boolean> {
  return (await activateWebRuntimeSessionTabWithOutcome(args)) === 'applied'
}

export async function activateWebRuntimeSessionTabWithOutcome(
  args: TabActivation
): Promise<TabOutcome> {
  if (isActivationExpired(args)) {
    return 'failed'
  }
  // COMPAT(legacy-relay-bridge, revisit 2027-01-15): an older relay runs a pane in this tab, and
  // activating that pane on the managed server would start a second shell there that no tab shows.
  // A click names no leaf, so the pane on screen does; the server would otherwise pick the first.
  // Loaded lazily: the module subscribes to main's pane list on import, and terminal panes load it.
  const { hasLegacyRelayBridgedPane, isLegacyRelayBridgedTab } =
    await import('@/store/terminals/pty/legacy-relay-bridge-panes')
  if (isActivationExpired(args)) {
    return 'failed'
  }
  const leafId =
    args.leafId ??
    (hasLegacyRelayBridgedPane(args.tabId)
      ? useAppStore.getState().terminalLayoutsByTabId?.[args.tabId]?.activeLeafId
      : null)
  if (isLegacyRelayBridgedTab(args.tabId, leafId)) {
    // This gesture still supersedes an earlier tab's pending focus, as recording its own would.
    const environmentId = resolveTabEnvironmentId(args.environmentId)
    if (environmentId) {
      clearWebSessionFocusIntent(captureWebSessionIntentOwner(environmentId), args.worktreeId)
    }
    return 'applied'
  }
  return callWebRuntimeSessionTabMethod('session.tabs.activate', { ...args, leafId })
}

/** Only unknown-tab proves definitive absence and permits teardown; timeouts/disconnects merely mean retry later and may leave a live host tab. */
type TabOutcome = 'applied' | 'unknown-tab' | 'failed'
export type WebRuntimeSessionTabCloseOutcome = TabOutcome

export async function closeWebRuntimeSessionTab(args: {
  worktreeId: string
  tabId: string
  environmentId?: string | null
  reason: RuntimeSessionTabCloseReason
  publicationEpoch?: string | null
  terminalHandle?: string | null
  /** A replay's pairing; the call is refused if the environment was re-paired since. */
  expectedPairingRevision?: number
  /** The user confirmed closing a pinned tab; sent only to hosts that honour it. */
  force?: boolean
  /** The user confirmed only the pin; the host still refuses to drop unsaved text. */
  pinConfirmed?: boolean
  /** A held close re-sent, not a fresh click; marked so only to hosts that accept the mark. */
  replay?: true
}): Promise<WebRuntimeSessionTabCloseOutcome> {
  return whileFrameDrawnCloseIsUnanswered(resolveTabEnvironmentId(args.environmentId), args, () =>
    callWebRuntimeSessionTabMethod('session.tabs.close', args)
  )
}

/** Sends again the user closes a host snapshot proved reachable; see `takeDueWebSessionCloseReplays`. */
export async function replayWebSessionTabCloses(
  environmentId: string,
  replays: readonly WebSessionCloseReplay[]
): Promise<void> {
  for (const replay of replays) {
    // Why: the close was the old pairing's; a replacement host must never receive it.
    if (!matchesWebSessionIntentOwner(replay.owner)) {
      settleWebSessionCloseReplay(appPairedTerminalTabCloseIntentStore, replay, true)
      continue
    }
    const outcome = await closeWebRuntimeSessionTab({
      worktreeId: replay.worktreeId,
      tabId: replay.hostTabIds[0],
      environmentId,
      reason: 'user',
      replay: true,
      ...(replay.owner.pairingRevision !== undefined
        ? { expectedPairingRevision: replay.owner.pairingRevision }
        : {}),
      ...(replay.force ? { force: true } : {}),
      ...(replay.pinConfirmed ? { pinConfirmed: true } : {})
    })
    const settled = settleWebSessionCloseReplay(
      appPairedTerminalTabCloseIntentStore,
      replay,
      outcome !== 'failed'
    )
    if (settled === 'retry') {
      scheduleWebSessionCloseReplayRelist(environmentId, replay.worktreeId)
      continue
    }
    if (settled === 'done') {
      // The host may have answered that it keeps the tab.
      redrawAfterKeptClose(environmentId, replay.worktreeId)
      continue
    }
    // The host kept failing the close and its tab is shown again rather than hidden forever.
    // The unchanged snapshot that made this replay due would otherwise be refused as stale.
    await refreshWebRuntimeSessionTabsSnapshot(environmentId, replay.worktreeId, {
      acceptCurrentSnapshot: true,
      background: true
    })
  }
}

function resolveTabEnvironmentId(environmentId: string | null | undefined): string | null {
  return (
    environmentId?.trim() ??
    useAppStore.getState().settings?.activeRuntimeEnvironmentId?.trim() ??
    null
  )
}

function recordBoundedActivationFocusIntent(
  owner: Parameters<typeof recordWebSessionFocusIntent>[0],
  args: {
    worktreeId: string
    leafId?: string | null
    expectedCurrentLocalTabId?: string | null
    signal?: AbortSignal
    focusIntentExpiresAt?: number
  },
  hostTabId: string
): boolean {
  if (isActivationExpired(args)) {
    return false
  }
  const cancelFocusIntent = recordWebSessionFocusIntent(
    owner,
    args.worktreeId,
    hostTabId,
    args.leafId ?? undefined,
    args.expectedCurrentLocalTabId,
    undefined,
    args.focusIntentExpiresAt
  )
  args.signal?.addEventListener('abort', cancelFocusIntent, { once: true })
  return true
}

async function callWebRuntimeSessionTabMethod(
  method: 'session.tabs.activate' | 'session.tabs.close',
  args: {
    worktreeId: string
    tabId: string
    environmentId?: string | null
    reason?: RuntimeSessionTabCloseReason
    publicationEpoch?: string | null
    terminalHandle?: string | null
    leafId?: string | null
    expectedCurrentLocalTabId?: string | null
    expectedPairingRevision?: number
    signal?: AbortSignal
    focusIntentExpiresAt?: number
    force?: boolean
    pinConfirmed?: boolean
    replay?: true
  }
): Promise<TabOutcome> {
  if (method === 'session.tabs.activate' && isActivationExpired(args)) {
    return 'failed'
  }
  const environmentId = resolveTabEnvironmentId(args.environmentId)
  if (!environmentId || !isWebRuntimeSessionActive(environmentId)) {
    if (environmentId && method === 'session.tabs.close' && args.reason === 'user') {
      holdUndeliveredUserClose(
        captureWebSessionIntentOwner(environmentId),
        args.worktreeId,
        [toHostSessionTabId(args.tabId)],
        args
      )
    }
    return 'failed'
  }
  const intentOwner =
    args.expectedPairingRevision !== undefined
      ? { environmentId, pairingRevision: args.expectedPairingRevision }
      : captureWebSessionIntentOwner(environmentId)
  const background = args.replay === true
  const callEnvironment = captureRuntimeEnvironmentCall(
    environmentId,
    intentOwner.pairingRevision,
    { background }
  )
  const closeIntentTabIds = new Set<string>()
  let activationHostTabId: string | null = null

  const isClose = method === 'session.tabs.close'
  const isLifecycleClose = isClose && args.reason !== 'user'
  if (isLifecycleClose && (!args.publicationEpoch || !args.terminalHandle)) {
    // Keep without host-generation/terminal-incarnation evidence; tab IDs can be stale or reused after reconnect.
    const { acceptReplayedWebSessionTabsSnapshot } = await import('../state')
    acceptReplayedWebSessionTabsSnapshot(environmentId, args.worktreeId)
    await refreshWebRuntimeSessionTabsSnapshot(environmentId, args.worktreeId)
    console.warn('[web-runtime-session] suppressed lifecycle close without incarnation evidence', {
      closeReason: args.reason
    })
    return 'failed'
  }

  // Frames draw this workspace's tabs and focus, so the mirror's intent ledgers skip it.
  const frameDrawn = isServerFrameDrawnWorkspace(environmentId, args.worktreeId)
  const immediateHostTabId = toHostSessionTabId(args.tabId)
  // The host's id for this tab; a frame-drawn close that never arrived is held under it for replay.
  let closeHostTabId = immediateHostTabId
  if (isClose && !frameDrawn) {
    // Why: record before async id resolution so a stale snapshot cannot flash the closed tab back.
    closeIntentTabIds.add(immediateHostTabId)
    recordWebSessionCloseIntent(intentOwner, args.worktreeId, immediateHostTabId, Date.now())
  }

  try {
    const { resolveHostSessionTabIdForWebSessionTab } =
      await import('../identity/tracking-mappings')
    const hostTabId =
      resolveHostSessionTabIdForWebSessionTab({
        environmentId,
        worktreeId: args.worktreeId,
        tabId: args.tabId
      }) ?? toHostSessionTabId(args.tabId)
    closeHostTabId = hostTabId
    if (isClose && !frameDrawn) {
      // Why: suppress until the host confirms removal, else an in-flight pre-close snapshot flashes the tab back.
      closeIntentTabIds.add(hostTabId)
      recordWebSessionCloseIntent(intentOwner, args.worktreeId, hostTabId, Date.now())
    } else if (!isClose && !frameDrawn) {
      if (!recordBoundedActivationFocusIntent(intentOwner, args, hostTabId)) {
        return 'failed'
      }
      activationHostTabId = hostTabId
    }
    const userCloseParams =
      isClose && !isLifecycleClose ? await userTabCloseParams(environmentId, args) : {}
    const response = await callEnvironment({
      // Generation cutover must fail closed before old hosts’ destructive legacy close handlers; they lack this additive method.
      method: isLifecycleClose ? 'session.tabs.closeLifecycle' : method,
      params: {
        worktree: toRuntimeWorktreeSelector(args.worktreeId),
        tabId: hostTabId,
        ...(method === 'session.tabs.activate'
          ? {
              ...(args.leafId ? { leafId: args.leafId } : {}),
              // Why: the additive navigation target protects new hosts while notifyClients:false protects old hosts.
              notifyClients: false,
              navigation: 'caller' as const,
              // Tab clicks, shortcuts and palette picks must wake slept panes.
              intent: 'user' as const
            }
          : {}),
        ...(isLifecycleClose
          ? {
              reason: args.reason,
              publicationEpoch: args.publicationEpoch,
              terminal: args.terminalHandle
            }
          : isClose
            ? userCloseParams
            : {})
      },
      timeoutMs: WEB_SESSION_TAB_RPC_TIMEOUT_MS
    })
    const result = unwrapRuntimeRpcResult(
      response as RuntimeRpcResponse<RuntimeMobileSessionTabCloseResult | undefined>
    )
    if (isClose) {
      if (frameDrawn && result?.refused === true) {
        showFrameDrawnTabAgain(environmentId, args.worktreeId, args.tabId)
      }
      if (result?.refused === true && result.snapshotRepublished === true) {
        // Restore authoritative live PTYs only on republication; keep dead-leaf refusals hidden.
        clearWebSessionCloseIntent(intentOwner, args.worktreeId, immediateHostTabId)
        clearWebSessionCloseIntent(intentOwner, args.worktreeId, hostTabId)
        const { acceptReplayedWebSessionTabsSnapshot } = await import('../state')
        acceptReplayedWebSessionTabsSnapshot(environmentId, args.worktreeId)
      }
      await refreshWebRuntimeSessionTabsSnapshot(environmentId, args.worktreeId, {
        expectedEnvironmentPairingRevision: intentOwner.pairingRevision,
        background
      })
    }
    return 'applied'
  } catch (error) {
    if (activationHostTabId) {
      clearWebSessionFocusIntentIfMatches(intentOwner, args.worktreeId, activationHostTabId)
    }
    // tab_not_found/terminal_tab_not_found prove absence: keep suppression without TTL or stale snapshots resurrect unclosable panes (#9194, #21189). selector_not_found is transient worktree discovery (remote-browser-stream-errors.ts); every other failure remains retryable.
    const hostHasNoSuchTab =
      hasRuntimeRpcErrorCode(error, 'tab_not_found') ||
      hasRuntimeRpcErrorCode(error, 'terminal_tab_not_found')
    const undeliveredUserClose =
      isClose && args.reason === 'user' && !hostHasNoSuchTab && isUndeliveredCloseFailure(error)
    if (isClose && frameDrawn && !undeliveredUserClose) {
      // The window dropped the tab; a refused close (a pinned tab, say) draws what the server kept.
      showFrameDrawnTabAgain(environmentId, args.worktreeId, args.tabId)
    }
    if (undeliveredUserClose) {
      // Why: clearing here let the host's next snapshot bring back a tab the user closed (STA-6224).
      // The resolved host id was added last and is the one the host knows.
      holdUndeliveredUserClose(
        intentOwner,
        args.worktreeId,
        frameDrawn ? [closeHostTabId] : [...closeIntentTabIds].toReversed(),
        args
      )
    } else {
      for (const hostTabId of closeIntentTabIds) {
        if (hostHasNoSuchTab) {
          makeWebSessionCloseIntentDurable(intentOwner, args.worktreeId, hostTabId)
        } else {
          clearWebSessionCloseIntent(intentOwner, args.worktreeId, hostTabId)
        }
      }
    }
    if (isLifecycleClose) {
      const { acceptReplayedWebSessionTabsSnapshot } = await import('../state')
      acceptReplayedWebSessionTabsSnapshot(environmentId, args.worktreeId)
      await refreshWebRuntimeSessionTabsSnapshot(environmentId, args.worktreeId, {
        expectedEnvironmentPairingRevision: intentOwner.pairingRevision
      })
    }
    console.warn(
      `[web-runtime-session] failed to ${isClose ? 'close' : 'activate'} tab:`,
      errorMessage(error)
    )
    return hostHasNoSuchTab ? 'unknown-tab' : 'failed'
  }
}
