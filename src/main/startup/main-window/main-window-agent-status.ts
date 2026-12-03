import { publishedOrcaSessionId } from '../../agent-hooks/identity/pane-agent-identities'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { setMigrationUnsupportedPtyListener } from '../../agent-hooks/observations/migration-unsupported-pty-state'
import {
  appWindowByKey,
  appWindowOfKind,
  focusedFullWindow,
  fullAppWindows,
  type AppWindowEntry
} from '../../window/app-window-registry'
import {
  ownerOf,
  sendToAllFullWindows,
  sendToMainWindow,
  sendToOwner
} from '../../window/app-window-routing'
import { mainProcessState as state } from '../main-process-state'
import { pickHostTurnEnd } from '../../../shared/agent-status/contracts/agent-status-types'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import { cliWriterTopology } from '../../agent-hooks/server/cli-writer-topology'
import { workspaceIdentityFor } from '../../runtime/window-ownership/workspace-identity-resolution'

export type ProcessAgentStatusListenerOptions = {
  onRecordAgentState: (agentType: string, status: string) => void
}

let installed = false
let recordAgentStateCallback: ProcessAgentStatusListenerOptions['onRecordAgentState'] | null = null
// Pin one fallback window while main is closed so working and done land in the same completion coordinator.
let closedMainEffectDelegateWebContentsId: number | null = null

export function resolveClosedMainEffectDelegate(
  liveFullWindows: readonly AppWindowEntry[],
  preferredFallback: AppWindowEntry | null
): AppWindowEntry | null {
  if (closedMainEffectDelegateWebContentsId !== null) {
    const pinned = liveFullWindows.find(
      (entry) =>
        entry.webContentsId === closedMainEffectDelegateWebContentsId &&
        !entry.window.isDestroyed() &&
        !entry.window.webContents.isDestroyed()
    )
    if (pinned) {
      return pinned
    }
    closedMainEffectDelegateWebContentsId = null
  }
  const chosen =
    (preferredFallback &&
    !preferredFallback.window.isDestroyed() &&
    !preferredFallback.window.webContents.isDestroyed()
      ? preferredFallback
      : null) ??
    liveFullWindows.find(
      (entry) => !entry.window.isDestroyed() && !entry.window.webContents.isDestroyed()
    ) ??
    null
  closedMainEffectDelegateWebContentsId = chosen?.webContentsId ?? null
  return chosen
}

export function resetClosedMainEffectDelegateForTests(): void {
  closedMainEffectDelegateWebContentsId = null
}

function resolveAgentStatusWorkspace(worktreeId: string, connectionId: string | null | undefined) {
  const hint = { connectionId }
  return (
    state.core.runtime?.resolveWorkspaceIdentity(worktreeId, hint) ??
    workspaceIdentityFor(worktreeId, hint)
  )
}

export function sendAgentStatusToFullWindows(
  statusEvent: Record<string, unknown>,
  worktreeId: string | undefined,
  connectionId: string | null | undefined
): void {
  const ws = worktreeId ? resolveAgentStatusWorkspace(worktreeId, connectionId) : null
  const ownerKey = ws ? ownerOf(ws) : MAIN_WINDOW_KEY
  const liveFullWindows = fullAppWindows()
  if (appWindowByKey(MAIN_WINDOW_KEY)) {
    closedMainEffectDelegateWebContentsId = null
  }
  let effectTarget = appWindowByKey(ownerKey)
  let ownerWindowClosed = false
  // If main owns the workspace while main is closed, pin one pop-out so alerts still fire (D10 / F4).
  if (!effectTarget && ownerKey === MAIN_WINDOW_KEY) {
    effectTarget = resolveClosedMainEffectDelegate(liveFullWindows, focusedFullWindow())
    ownerWindowClosed = effectTarget !== null
  }
  let observeOnlyEvent: Record<string, unknown> | null = null
  let closedOwnerEvent: Record<string, unknown> | null = null
  for (const entry of liveFullWindows) {
    if (entry.window.isDestroyed() || entry.window.webContents.isDestroyed()) {
      continue
    }
    const isEffectTarget =
      effectTarget !== null && entry.webContentsId === effectTarget.webContentsId
    const payload = isEffectTarget
      ? ownerWindowClosed
        ? (closedOwnerEvent ??= { ...statusEvent, ownerWindowClosed: true })
        : statusEvent
      : (observeOnlyEvent ??= { ...statusEvent, observeOnly: true })
    try {
      entry.window.webContents.send('agentStatus:set', payload)
    } catch {
      // Ignore disposed renderers during teardown.
    }
  }
}

/** Process-scoped agent hook listeners: survive main-window close while other full windows remain open. */
export function installMainWindowAgentStatusListeners(
  options: ProcessAgentStatusListenerOptions
): void {
  recordAgentStateCallback = options.onRecordAgentState
  if (installed) {
    return
  }
  installed = true
  agentHookServer.setListener((row) => {
    const {
      paneKey,
      tabId,
      worktreeId,
      connectionId,
      payload,
      receivedAt,
      evidenceObservedAt,
      stateStartedAt,
      turnStartedAt,
      turnEndedAt,
      turnEndDisposition,
      launchToken,
      providerSession,
      providerSessionOnly,
      promptInteractionKey,
      restoredUnconfirmed,
      observation,
      isReplay,
      authorityRestartId,
      structuredHost,
      programStatus,
      programStatusOnly,
      paneSleep,
      agentIdentity,
      identityOnly,
      agentPresence
    } = row
    // Renderer still owns structured rows; forwarding would give each pane key two writers until that bridge retires.
    if (structuredHost) {
      return
    }
    const launchConfig = state.core.runtime?.getLaunchStatementForPaneKey(
      paneKey,
      payload.agentType
    )
    // A tmux host's conversation reaches the window as shared so it leaves no resume checkpoint.
    const shared = cliWriterTopology(row) === 'shared' ? { executionHost: 'shared' as const } : {}
    if (providerSessionOnly) {
      // An ended agent's retained identity is no conversation for the window to checkpoint.
      if (agentPresence?.ended) {
        return
      }
      // Idle Pi session_start only refreshes resume identity; skip titles, telemetry and status UI.
      const providerSessionPayload = {
        ...payload,
        paneKey,
        ...(launchToken ? { launchToken } : {}),
        ...(launchConfig !== undefined ? { launchConfig } : {}),
        tabId,
        worktreeId,
        connectionId,
        receivedAt,
        ...(evidenceObservedAt !== undefined ? { evidenceObservedAt } : {}),
        stateStartedAt,
        ...(providerSession ? { providerSession } : {}),
        ...(observation ? { observation } : {}),
        ...shared,
        providerSessionOnly: true
      }
      if (worktreeId) {
        sendToOwner(
          resolveAgentStatusWorkspace(worktreeId, connectionId),
          'agentStatus:set',
          providerSessionPayload
        )
      } else {
        sendToMainWindow('agentStatus:set', providerSessionPayload)
      }
      return
    }
    const runtime = state.core.runtime
    const orchestration = runtime?.getAgentStatusOrchestrationContextForPaneKey(paneKey)
    const terminalHandle = runtime?.getAgentStatusTerminalHandleForPaneKey(paneKey)
    const statusEvent = {
      ...(authorityRestartId && isReplay !== true ? { authorityRestartId } : {}),
      ...payload,
      paneKey,
      ...(launchToken ? { launchToken } : {}),
      ...(launchConfig !== undefined ? { launchConfig } : {}),
      ...(terminalHandle ? { terminalHandle } : {}),
      tabId,
      worktreeId,
      connectionId,
      receivedAt,
      ...(evidenceObservedAt !== undefined ? { evidenceObservedAt } : {}),
      stateStartedAt,
      ...(turnStartedAt !== undefined ? { turnStartedAt } : {}),
      ...pickHostTurnEnd({ turnEndedAt, turnEndDisposition }),
      ...(providerSession ? { providerSession } : {}),
      ...(publishedOrcaSessionId(agentIdentity) !== undefined
        ? { orcaSessionId: publishedOrcaSessionId(agentIdentity) }
        : {}),
      ...(promptInteractionKey ? { promptInteractionKey } : {}),
      ...(restoredUnconfirmed ? { restoredUnconfirmed: true } : {}),
      ...(observation ? { observation } : {}),
      ...(orchestration ? { orchestration } : {}),
      ...(programStatus ? { programStatus } : {}),
      ...(programStatusOnly === true ? { programStatusOnly: true } : {}),
      ...(paneSleep ? { paneSleep } : {}),
      ...shared,
      ...(agentPresence?.session && !agentPresence.ended
        ? { paneOwner: { agent: agentPresence.agent, session: agentPresence.session } }
        : {}),
      // Mark reconnect replays so cached completions do not notify again.
      ...(isReplay === true ? { isReplay: true } : {})
    }
    sendAgentStatusToFullWindows(statusEvent, worktreeId, connectionId)
    appWindowOfKind('dashboard')?.webContents.send('agentStatus:set', statusEvent)
    // A facet-only republish (progress tick) or a settled id is not a state the agent entered.
    if (programStatusOnly !== true && identityOnly !== true) {
      recordAgentStateCallback?.(payload.agentType ?? 'unknown', payload.state)
    }
  })
  agentHookServer.setPaneStatusClearListener((clear) => {
    sendToAllFullWindows('agentStatus:clear', clear)
    appWindowOfKind('dashboard')?.webContents.send('agentStatus:clear', clear)
  })
  setMigrationUnsupportedPtyListener((event) => {
    if (event.type === 'set') {
      sendToAllFullWindows('agentStatus:migrationUnsupported', event.entry)
    } else {
      sendToAllFullWindows('agentStatus:migrationUnsupportedClear', {
        ptyId: event.ptyId
      })
    }
  })
}
