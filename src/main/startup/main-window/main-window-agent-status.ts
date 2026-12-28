import { publishedOrcaSessionId } from '../../agent-hooks/identity/pane-agent-identities'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { setMigrationUnsupportedPtyListener } from '../../agent-hooks/observations/migration-unsupported-pty-state'
import {
  appWindowByKey,
  appWindowOfKind,
  focusedFullWindow,
  fullAppWindows
} from '../../window/app-window-registry'
import { ownerOfTab, sendToAllFullWindows, sendToMainWindow } from '../../window/app-window-routing'
import { mainProcessState as state } from '../main-process-state'
import { isDesktopCoreOwnerBackend } from '../../../shared/backend/desktop-core-owner-switch'
import { pickHostTurnEnd } from '../../../shared/agent-status/contracts/agent-status-types'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import { getWindowOwnershipReader } from '../../runtime/window-ownership/window-ownership-reader'
import { cliWriterTopology } from '../../agent-hooks/server/rows/cli-writer-topology'
import { workspaceIdentityFor } from '../../runtime/window-ownership/workspace-identity-resolution'
import * as windowTitleStatus from '../../window/window-title-status'
import {
  ownerWindowHearsMigrationNotice,
  ownerWindowShowsAgentPane
} from '../../agent-hooks/window/owner-window-agent-status'
import {
  activeMainWorkingByPaneKey,
  clearClosedMainEffectDelegatePin,
  clearClosedMainWorkingBaselineForPane,
  resolveClosedMainEffectDelegate,
  seededDelegatePanes
} from './closed-main-effect-delegate'

export type ProcessAgentStatusListenerOptions = {
  onRecordAgentState: (agentType: string, status: string) => void
}

let recordAgentStateCallback: ProcessAgentStatusListenerOptions['onRecordAgentState'] | null = null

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
  const tabId = typeof statusEvent.tabId === 'string' ? statusEvent.tabId : null
  const ownerKey = ws && getWindowOwnershipReader() ? ownerOfTab(ws, tabId) : MAIN_WINDOW_KEY
  if (statusEvent.switchFailure) {
    const owner = appWindowByKey(ownerKey)
    let target = owner
    if (ownerKey === MAIN_WINDOW_KEY) {
      if (owner) {
        clearClosedMainEffectDelegatePin()
      } else {
        target = resolveClosedMainEffectDelegate(fullAppWindows(), focusedFullWindow())
      }
    }
    const payload = { ...statusEvent, ownerWindowClosed: !owner }
    target?.window.webContents.send('agentStatus:switchFailure', payload)
    return
  }
  windowTitleStatus.notifyWindowTitleAgentStatusEvent(statusEvent, ws)
  const paneKey = typeof statusEvent.paneKey === 'string' ? statusEvent.paneKey : null
  const isRealStateChange =
    statusEvent.programStatusOnly !== true && statusEvent.identityOnly !== true
  let baselineWorkingToSeed: Record<string, unknown> | null = null
  if (paneKey) {
    if (ownerKey !== MAIN_WINDOW_KEY) {
      activeMainWorkingByPaneKey.delete(paneKey)
      seededDelegatePanes.delete(paneKey)
    } else if (isRealStateChange) {
      const isPlainWorking =
        statusEvent.state === 'working' && statusEvent.turnCompletedAt === undefined
      if (isPlainWorking) {
        activeMainWorkingByPaneKey.set(paneKey, statusEvent)
      } else {
        baselineWorkingToSeed = activeMainWorkingByPaneKey.get(paneKey) ?? null
        if (
          statusEvent.state === 'done' ||
          statusEvent.state === 'idle' ||
          statusEvent.state === 'stopped'
        ) {
          activeMainWorkingByPaneKey.delete(paneKey)
        }
      }
    }
  }
  const liveFullWindows = fullAppWindows()
  if (appWindowByKey(MAIN_WINDOW_KEY)) {
    clearClosedMainEffectDelegatePin()
  }
  let effectTarget = appWindowByKey(ownerKey)
  let ownerWindowClosed = false
  // If main owns the workspace while main is closed, pin one pop-out so alerts still fire.
  if (!effectTarget && ownerKey === MAIN_WINDOW_KEY) {
    effectTarget = resolveClosedMainEffectDelegate(liveFullWindows, focusedFullWindow())
    ownerWindowClosed = effectTarget !== null
  }
  if (ownerWindowClosed && effectTarget && paneKey) {
    if (
      statusEvent.state === 'working' &&
      statusEvent.turnCompletedAt === undefined &&
      isRealStateChange
    ) {
      seededDelegatePanes.add(paneKey)
    } else if (baselineWorkingToSeed && !seededDelegatePanes.has(paneKey)) {
      seededDelegatePanes.add(paneKey)
      try {
        effectTarget.window.webContents.send('agentStatus:set', {
          ...baselineWorkingToSeed,
          ownerWindowClosed: true
        })
      } catch {
        // Ignore disposed renderers during teardown.
      }
    }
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
  // Backend-owned desktop routes hook rows through backend-core-ipc-forwarding instead.
  if (isDesktopCoreOwnerBackend() && !state.isServeMode) {
    return
  }
  recordAgentStateCallback = options.onRecordAgentState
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
    if (!ownerWindowShowsAgentPane(state.core.runtime, { paneKey, worktreeId })) {
      return
    }
    // Renderer still owns structured rows; forwarding would give each pane key two writers until that bridge retires.
    // Still report structured chat status for non-main owners (e.g. bot/tab windows) to the OS window title coordinator.
    if (structuredHost) {
      if (!providerSessionOnly && worktreeId) {
        const ws = resolveAgentStatusWorkspace(worktreeId, connectionId)
        if (
          state.core.runtime?.windowOwnership.hasNonMainOwners() &&
          ownerOfTab(ws, tabId) !== MAIN_WINDOW_KEY
        ) {
          windowTitleStatus.notifyWindowTitleAgentStatusEvent(
            {
              ...payload,
              paneKey,
              ...(restoredUnconfirmed ? { restoredUnconfirmed: true } : {}),
              ...(programStatusOnly === true ? { programStatusOnly: true } : {}),
              ...(identityOnly === true ? { identityOnly: true } : {})
            },
            ws,
            { secondaryOnly: true }
          )
        } else {
          windowTitleStatus.clearWindowTitleAgentStatus(paneKey)
        }
      }
      return
    }
    const launchConfig = state.core.runtime?.parts.launches.getLaunchStatementForPaneKey(paneKey, {
      agentType: payload.agentType,
      launchToken,
      providerSession
    })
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
        const ws = resolveAgentStatusWorkspace(worktreeId, connectionId)
        const owner = appWindowByKey(ownerOfTab(ws, tabId))
        owner?.window.webContents.send('agentStatus:set', providerSessionPayload)
      } else {
        sendToMainWindow('agentStatus:set', providerSessionPayload)
      }
      return
    }
    const runtime = state.core.runtime
    const orchestration = runtime?.getAgentStatusOrchestrationContextForPaneKey(paneKey)
    const terminalHandle = runtime?.getAgentStatusTerminalHandleForPaneKey(paneKey)
    const limits = runtime?.parts.usageLimits.terminalUsageLimit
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
      switchAlertAt: limits?.alertStamp({ paneKey, turnEndedAt }, payload.mainAgent),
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
    if ('paneKey' in clear && !ownerWindowShowsAgentPane(state.core.runtime, clear)) {
      return
    }
    if ('paneKey' in clear && typeof clear.paneKey === 'string') {
      clearClosedMainWorkingBaselineForPane(clear.paneKey)
      windowTitleStatus.clearWindowTitleAgentStatus(clear.paneKey)
    }
    sendToAllFullWindows('agentStatus:clear', clear)
    appWindowOfKind('dashboard')?.webContents.send('agentStatus:clear', clear)
  })
  setMigrationUnsupportedPtyListener((event) => {
    const runtime = state.core.runtime
    if (
      !(event.type === 'set'
        ? ownerWindowHearsMigrationNotice(runtime, event.entry)
        : ownerWindowShowsAgentPane(runtime, { ptyId: event.ptyId }))
    ) {
      return
    }
    if (event.type === 'set') {
      sendToAllFullWindows('agentStatus:migrationUnsupported', event.entry)
    } else {
      sendToAllFullWindows('agentStatus:migrationUnsupportedClear', {
        ptyId: event.ptyId
      })
    }
  })
}
