import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { setMigrationUnsupportedPtyListener } from '../../agent-hooks/observations/migration-unsupported-pty-state'
import {
  appWindowByKey,
  appWindowOfKind,
  focusedFullWindow,
  fullAppWindows,
  windowOfSender
} from '../../window/app-window-registry'
import { ownerOfTab, sendToAllFullWindows, sendToMainWindow } from '../../window/app-window-routing'
import { mainProcessState as state } from '../main-process-state'
import type { WebContents } from 'electron'
import type {
  AgentStatusClearIpcPayload,
  AgentStatusIpcPayload
} from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import { getWindowOwnershipReader } from '../../runtime/window-ownership/window-ownership-reader'
import { workspaceIdentityFor } from '../../runtime/window-ownership/workspace-identity-resolution'
import * as windowTitleStatus from '../../window/window-title-status'
import {
  ownerWindowHearsMigrationNotice,
  ownerWindowShowsAgentPane
} from '../../agent-hooks/window/owner-window-agent-status'
import {
  buildAgentStatusWindowPush,
  type AgentStatusWindowPush
} from '../../agent-hooks/window/agent-status-window-push'
import {
  activeMainWorkingByPaneKey,
  clearClosedMainEffectDelegatePin,
  clearClosedMainEffectDelegateState,
  clearClosedMainWorkingBaselineForPane,
  resetClosedMainEffectDelegateForTests,
  resolveClosedMainEffectDelegate,
  seededDelegatePanes
} from './closed-main-effect-delegate'
import {
  driveSyntheticTitleFromHookStatus,
  stopSyntheticTitleSpinner
} from './synthetic-title-runtime'

export {
  clearClosedMainEffectDelegateState,
  clearClosedMainWorkingBaselineForPane,
  resetClosedMainEffectDelegateForTests,
  resolveClosedMainEffectDelegate
}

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

function resolveAgentStatusOwnerKey(
  ws: ReturnType<typeof resolveAgentStatusWorkspace> | null,
  tabId: string | null | undefined
): string {
  return ws && getWindowOwnershipReader() ? ownerOfTab(ws, tabId) : MAIN_WINDOW_KEY
}

export function sendAgentStatusToFullWindows(
  statusEvent: Record<string, unknown>,
  worktreeId: string | undefined,
  connectionId: string | null | undefined
): void {
  const ws = worktreeId ? resolveAgentStatusWorkspace(worktreeId, connectionId) : null
  windowTitleStatus.notifyWindowTitleAgentStatusEvent(statusEvent, ws)
  const tabId = typeof statusEvent.tabId === 'string' ? statusEvent.tabId : null
  const ownerKey = resolveAgentStatusOwnerKey(ws, tabId)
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
  // If main owns the workspace while main is closed, pin one pop-out so alerts still fire (D10 / F4).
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

/** Route an already-projected agent status push into main's window/title/breadcrumb targets. */
export function deliverAgentStatusWindowPush(
  push: AgentStatusWindowPush,
  options?: {
    driveSyntheticTitle?: boolean
    onRecordAgentState?: (agentType: string, status: string) => void
  }
): void {
  if (push.kind === 'structured') {
    if (!push.worktreeId || !push.paneKey) {
      return
    }
    const ws = resolveAgentStatusWorkspace(push.worktreeId, push.connectionId)
    const ownership = getWindowOwnershipReader()
    if (
      (state.core.runtime?.windowOwnership.hasNonMainOwners() ??
        ownership?.hasNonMainOwners?.() ??
        false) &&
      resolveAgentStatusOwnerKey(ws, push.tabId) !== MAIN_WINDOW_KEY
    ) {
      windowTitleStatus.notifyWindowTitleAgentStatusEvent(push.statusEvent, ws, {
        secondaryOnly: true
      })
    } else {
      windowTitleStatus.clearWindowTitleAgentStatus(push.paneKey)
    }
    return
  }
  if (push.kind === 'providerSessionOnly') {
    if (push.worktreeId) {
      const ws = resolveAgentStatusWorkspace(push.worktreeId, push.connectionId)
      const owner = appWindowByKey(resolveAgentStatusOwnerKey(ws, push.tabId))
      owner?.window.webContents.send('agentStatus:set', push.statusEvent)
    } else {
      sendToMainWindow('agentStatus:set', push.statusEvent)
    }
    return
  }
  if (push.kind !== 'live') {
    return
  }
  sendAgentStatusToFullWindows(push.statusEvent, push.worktreeId, push.connectionId)
  appWindowOfKind('dashboard')?.webContents.send('agentStatus:set', push.statusEvent)
  if (options?.driveSyntheticTitle && push.syntheticTitle) {
    driveSyntheticTitleFromHookStatus(push.syntheticTitle)
  }
  if (push.recordBreadcrumb) {
    ;(options?.onRecordAgentState ?? recordAgentStateCallback)?.(
      push.recordBreadcrumb.agentType,
      push.recordBreadcrumb.state
    )
  }
}

/** Route an agent status clear event into main's window/title/delegate targets. */
export function deliverAgentStatusClear(
  clear: AgentStatusClearIpcPayload,
  options?: { stopSyntheticTitle?: boolean }
): void {
  if ('paneKey' in clear && typeof clear.paneKey === 'string') {
    clearClosedMainWorkingBaselineForPane(clear.paneKey)
    windowTitleStatus.clearWindowTitleAgentStatus(clear.paneKey)
    if (options?.stopSyntheticTitle) {
      stopSyntheticTitleSpinner(clear.paneKey)
    }
  }
  sendToAllFullWindows('agentStatus:clear', clear)
  appWindowOfKind('dashboard')?.webContents.send('agentStatus:clear', clear)
}

/** Tag snapshot rows owned by another live window as `observeOnly` for the requesting window. */
export function tagAgentStatusSnapshotForSender(
  entries: AgentStatusIpcPayload[],
  sender: WebContents | null | undefined
): AgentStatusIpcPayload[] {
  const senderWindow = sender ? windowOfSender(sender) : null
  if (!senderWindow) {
    return entries
  }
  return entries.map((enriched) => {
    if (!enriched.worktreeId) {
      return enriched
    }
    const ws = resolveAgentStatusWorkspace(enriched.worktreeId, enriched.connectionId)
    const ownerKey = resolveAgentStatusOwnerKey(ws, enriched.tabId)
    const effectTarget =
      appWindowByKey(ownerKey) ?? (ownerKey === MAIN_WINDOW_KEY ? focusedFullWindow() : null)
    if (effectTarget && effectTarget.webContentsId !== senderWindow.webContentsId) {
      return { ...enriched, observeOnly: true as const }
    }
    return enriched
  })
}

/** Process-scoped agent hook listeners: survive main-window close while other full windows remain open. */
export function installMainWindowAgentStatusListeners(
  options: ProcessAgentStatusListenerOptions
): void {
  recordAgentStateCallback = options.onRecordAgentState
  agentHookServer.setListener((row) => {
    const push = buildAgentStatusWindowPush(row, state.core.runtime)
    if (push) {
      deliverAgentStatusWindowPush(push)
    }
  })
  agentHookServer.setPaneStatusClearListener((clear) => {
    if ('paneKey' in clear && !ownerWindowShowsAgentPane(state.core.runtime, clear)) {
      return
    }
    deliverAgentStatusClear(clear)
  })
  setMigrationUnsupportedPtyListener((event) => {
    const runtime = state.core.runtime
    const allowed =
      event.type === 'set'
        ? ownerWindowHearsMigrationNotice(runtime, event.entry)
        : ownerWindowShowsAgentPane(runtime, { ptyId: event.ptyId })
    if (!allowed) {
      return
    }
    sendToAllFullWindows(
      event.type === 'set'
        ? 'agentStatus:migrationUnsupported'
        : 'agentStatus:migrationUnsupportedClear',
      event.type === 'set' ? event.entry : { ptyId: event.ptyId }
    )
  })
}
