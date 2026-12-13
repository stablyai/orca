import { ipcMain } from 'electron'
import type {
  AgentStatusIpcPayload,
  MigrationUnsupportedPtyEntry
} from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentInterruptInferenceRequest } from '../../../shared/agent-status/lifecycle/agent-interrupt-intent'
import type { AgentQuestionAnsweredInferenceRequest } from '../../../shared/agent-status/lifecycle/agent-question-answered-intent'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { getMigrationUnsupportedPtySnapshot } from '../../agent-hooks/observations/migration-unsupported-pty-state'
import {
  ownerWindowHearsMigrationNotice,
  ownerWindowShowsAgentPane,
  type OwnerWindowAgentStatusRuntime
} from '../../agent-hooks/window/owner-window-agent-status'
import { registerAgentPaneAuthorityIpcHandlers } from './agent-pane-authority-ipc'
import { registerAgentStatusRowTeardownIpcHandlers } from './agent-status-row-teardown-ipc'
import { createAgentPaneAuthorityOwnership } from './agent-pane-authority-ownership'
import {
  enrichAgentStatusIpcPayload,
  type AgentStatusRuntimeEnrichment
} from './agent-status-ipc-boundary'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import { workspaceIdentityFor } from '../../runtime/window-ownership/workspace-identity-resolution'
import { appWindowByKey, focusedFullWindow, windowOfSender } from '../../window/app-window-registry'
import { ownerOfTab } from '../../window/app-window-routing'
import {
  withPinnedClaudeAccount,
  type PinnedClaudePaneLookup
} from '../../claude-accounts/pinned-claude-pane-account'

type AgentHookHandlerDependencies = {
  getPtyIdForPaneKey?: (paneKey: string) => string | undefined
  sessionStore?: {
    getWorkspaceSession: () => {
      terminalLayoutsByTabId?: ReturnType<PinnedClaudePaneLookup['getPersistedTerminalLayouts']>
    }
  }
}

// Startup auto-installs hooks; renderer removal would misleadingly revert on the next launch.
export function registerAgentHookHandlers(
  runtime?: AgentStatusRuntimeEnrichment &
    Partial<Pick<OrcaRuntimeService, 'terminalWorkerRestartOffers' | 'resolveWorkspaceIdentity'>> &
    Partial<OwnerWindowAgentStatusRuntime>,
  dependencies: AgentHookHandlerDependencies = {}
): void {
  // Allow safe re-registration independently of the outer module guard.
  ipcMain.removeHandler('agentStatus:getSnapshot')
  ipcMain.removeHandler('agentStatus:inferInterrupt')
  ipcMain.removeHandler('agentStatus:inferQuestionAnswered')
  ipcMain.removeHandler('agentStatus:hasVerifiableAgentProcess')
  ipcMain.removeHandler('agentStatus:getMigrationUnsupportedSnapshot')
  ipcMain.removeHandler('agentStatus:hasRestartOffers')
  registerAgentStatusRowTeardownIpcHandlers()
  registerAgentPaneAuthorityIpcHandlers({
    ownsPty: createAgentPaneAuthorityOwnership({
      getPtyIdForPaneKey: dependencies.getPtyIdForPaneKey,
      getRuntimeTerminalHandleForPaneKey: (paneKey) =>
        runtime?.getAgentStatusTerminalHandleForPaneKey(paneKey)
    })
  })
  const pinnedPaneLookup: PinnedClaudePaneLookup = {
    getLivePtyIdForPaneKey: (paneKey) => dependencies.getPtyIdForPaneKey?.(paneKey),
    getPersistedTerminalLayouts: () =>
      dependencies.sessionStore?.getWorkspaceSession().terminalLayoutsByTabId
  }
  ipcMain.handle('agentStatus:getSnapshot', (event): AgentStatusIpcPayload[] => {
    const senderWindow = event?.sender ? windowOfSender(event.sender) : null
    // Pull after workspace hydration to replay enriched statuses without losing startup rows.
    return (
      agentHookServer
        .getStatusSnapshot({ excludeEndedProviderSessions: true })
        // Same rule as the live push: the renderer's feed bridge owns structured rows for now.
        // The snapshot the owner's window pulls on load follows the rule its live pushes do.
        .filter(
          (entry) => entry.structuredHost === undefined && ownerWindowShowsAgentPane(runtime, entry)
        )
        .map((entry) => {
          const enriched = withPinnedClaudeAccount(
            enrichAgentStatusIpcPayload(entry, runtime),
            pinnedPaneLookup
          )
          if (!senderWindow || !enriched.worktreeId) {
            return enriched
          }
          const hint = { connectionId: enriched.connectionId }
          const ownerKey = ownerOfTab(
            runtime?.resolveWorkspaceIdentity?.(enriched.worktreeId, hint) ??
              workspaceIdentityFor(enriched.worktreeId, hint),
            enriched.tabId
          )
          const effectTarget =
            appWindowByKey(ownerKey) ?? (ownerKey === MAIN_WINDOW_KEY ? focusedFullWindow() : null)
          if (effectTarget && effectTarget.webContentsId !== senderWindow.webContentsId) {
            return { ...enriched, observeOnly: true as const }
          }
          return enriched
        })
    )
  })
  ipcMain.handle('agentStatus:inferInterrupt', (_event, request: unknown): boolean => {
    if (typeof request !== 'object' || request === null) {
      return false
    }
    return agentHookServer.inferInterrupt(request as AgentInterruptInferenceRequest)
  })
  ipcMain.handle('agentStatus:inferQuestionAnswered', (_event, request: unknown): boolean => {
    if (typeof request !== 'object' || request === null) {
      return false
    }
    return agentHookServer.inferQuestionAnswered(request as AgentQuestionAnsweredInferenceRequest)
  })
  ipcMain.handle('agentStatus:hasVerifiableAgentProcess', (_event, paneKey: unknown): boolean =>
    typeof paneKey === 'string' ? agentHookServer.hasVerifiableAgentProcess(paneKey) : false
  )
  // Each window asks once it mounts: a push sent before then, or to another window, never reached it.
  ipcMain.handle(
    'agentStatus:hasRestartOffers',
    (): boolean => (runtime?.terminalWorkerRestartOffers?.list().length ?? 0) > 0
  )
  ipcMain.handle(
    'agentStatus:getMigrationUnsupportedSnapshot',
    (): MigrationUnsupportedPtyEntry[] =>
      getMigrationUnsupportedPtySnapshot().filter((entry) =>
        ownerWindowHearsMigrationNotice(runtime, entry)
      )
  )
}
