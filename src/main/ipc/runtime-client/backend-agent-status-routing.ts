import type { WebContents } from 'electron'
import type {
  AgentStatusClearIpcPayload,
  AgentStatusIpcPayload
} from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { MAIN_WINDOW_KEY } from '#shared/window-ownership/window-claims'
import type {
  AgentAwakeLeaseHostMessage,
  AgentStatusWindowPush
} from '../../agent-hooks/window/agent-status-window-push'
import { recordCoalescedCrashBreadcrumb } from '../../crash-reporting/breadcrumbs/crash-breadcrumb-store'
import { getWindowOwnershipReader } from '../../runtime/window-ownership/window-ownership-reader'
import { workspaceIdentityFor } from '../../runtime/window-ownership/workspace-identity-resolution'
import { mainProcessState as state } from '../../startup/main-process-state'
import { clearClosedMainWorkingBaselineForPane } from '../../startup/main-window/closed-main-effect-delegate'
import { sendAgentStatusToFullWindows } from '../../startup/main-window/main-window-agent-status'
import {
  appWindowByKey,
  appWindowOfKind,
  focusedFullWindow,
  windowOfSender
} from '../../window/app-window-registry'
import { ownerOfTab, sendToAllFullWindows, sendToMainWindow } from '../../window/app-window-routing'
import * as windowTitleStatus from '../../window/window-title-status'

const FULL_WINDOW_AGENT_STATUS_CHANNELS = new Set([
  'agentStatus:migrationUnsupported',
  'agentStatus:migrationUnsupportedClear',
  'agentStatus:legacyWorkerTerminalRecovery',
  'agentStatus:restartOffersChanged'
])

function resolveOwnerKey(
  worktreeId: string,
  connectionId: string | null | undefined,
  tabId?: string
) {
  const ws =
    state.core.runtime?.parts.catalog.resolveWorkspaceIdentity(worktreeId, { connectionId }) ??
    workspaceIdentityFor(worktreeId, { connectionId })
  return {
    ws,
    ownerKey: getWindowOwnershipReader() ? ownerOfTab(ws, tabId ?? null) : MAIN_WINDOW_KEY
  }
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
    const { ownerKey } = resolveOwnerKey(enriched.worktreeId, enriched.connectionId, enriched.tabId)
    const target =
      appWindowByKey(ownerKey) ?? (ownerKey === MAIN_WINDOW_KEY ? focusedFullWindow() : null)
    return target && target.webContentsId !== senderWindow.webContentsId
      ? { ...enriched, observeOnly: true as const }
      : enriched
  })
}

/** Route backend `runtime-ipc.host` agentStatus channels into main's window/title/awake/breadcrumb targets. */
export function routeAgentStatusHostSend(channel: string, args: unknown[]): boolean {
  if (channel === 'agentStatus:set') {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: backend publisher sends typed AgentStatusWindowPush; shape is checked below.
    const push = args[0] as AgentStatusWindowPush | undefined
    if (!push || typeof push !== 'object' || !('kind' in push)) {
      return true
    }
    if (push.kind === 'structured' && push.worktreeId && push.paneKey) {
      const { ws, ownerKey } = resolveOwnerKey(push.worktreeId, push.connectionId, push.tabId)
      if (getWindowOwnershipReader()?.hasNonMainOwners?.() && ownerKey !== MAIN_WINDOW_KEY) {
        windowTitleStatus.notifyWindowTitleAgentStatusEvent(push.statusEvent, ws, {
          secondaryOnly: true
        })
      } else {
        windowTitleStatus.clearWindowTitleAgentStatus(push.paneKey)
      }
    } else if (push.kind === 'providerSessionOnly') {
      const target = push.worktreeId
        ? appWindowByKey(resolveOwnerKey(push.worktreeId, push.connectionId, push.tabId).ownerKey)
            ?.window.webContents
        : null
      if (target) {
        target.send('agentStatus:set', push.statusEvent)
      } else if (!push.worktreeId) {
        sendToMainWindow('agentStatus:set', push.statusEvent)
      }
    } else if (push.kind === 'live') {
      sendAgentStatusToFullWindows(push.statusEvent, push.worktreeId, push.connectionId)
      appWindowOfKind('dashboard')?.webContents.send('agentStatus:set', push.statusEvent)
      if (push.recordBreadcrumb) {
        const { agentType, state: agentState } = push.recordBreadcrumb
        recordCoalescedCrashBreadcrumb({
          name: 'agent_state_changed',
          data: { agentType, state: agentState },
          coalesceKey: `agent:${agentType}:${agentState}`,
          minIntervalMs: 30_000
        })
      }
    }
    return true
  }
  if (channel === 'agentStatus:clear') {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: backend publisher sends typed clear payloads; fields are checked below.
    const clear = args[0] as AgentStatusClearIpcPayload | undefined
    if (clear && typeof clear === 'object') {
      if ('paneKey' in clear && typeof clear.paneKey === 'string') {
        clearClosedMainWorkingBaselineForPane(clear.paneKey)
        windowTitleStatus.clearWindowTitleAgentStatus(clear.paneKey)
      }
      sendToAllFullWindows('agentStatus:clear', clear)
      appWindowOfKind('dashboard')?.webContents.send('agentStatus:clear', clear)
    }
    return true
  }
  if (FULL_WINDOW_AGENT_STATUS_CHANNELS.has(channel)) {
    sendToAllFullWindows(channel, args[0] ?? {})
    return true
  }
  if (channel === 'agentStatus:awakeLease') {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: backend publisher sends typed awake-lease messages over the trusted runtime port.
    const lease = args[0] as AgentAwakeLeaseHostMessage | undefined
    if (lease?.op === 'update') {
      state.agentAwakeService?.updateStatus(lease.paneKey, lease.status)
    } else if (lease?.op === 'freshness') {
      state.agentAwakeService?.observeStatusFreshness(lease.status)
    }
    return true
  }
  if (channel === 'terminalProcessAwake:count') {
    if (typeof args[0] === 'number') {
      state.agentAwakeService?.setActiveTerminalProcessCount(args[0])
    }
    return true
  }
  return false
}
