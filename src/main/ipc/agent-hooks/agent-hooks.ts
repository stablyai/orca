import type { IpcMainInvokeEvent } from 'electron'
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
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import {
  registerAgentPaneAuthorityIpcHandlers,
  type AgentStatusNotifyRegistrar
} from './agent-pane-authority-ipc'
import { registerAgentStatusRowTeardownIpcHandlers } from './agent-status-row-teardown-ipc'
import { createAgentPaneAuthorityOwnership } from './agent-pane-authority-ownership'
import {
  enrichAgentStatusIpcPayload,
  type AgentStatusRuntimeEnrichment
} from '../../agent-hooks/observations/agent-status-ipc-boundary'
import {
  withPinnedClaudeAccount,
  type PinnedClaudePaneLookup
} from '../../claude-accounts/pinned-claude-pane-account'
import type { TerminalWorkerRestartOffers } from '../../runtime/orchestration/workers/restart-resume/terminal-worker-restart-offers'

export type AgentHookIpcRegistrar = IpcHandleRegistrar &
  AgentStatusNotifyRegistrar & {
    removeHandler?(channel: string): void
  }

type AgentHookHandlerDependencies = {
  getPtyIdForPaneKey?: (paneKey: string) => string | undefined
  sessionStore?: {
    getWorkspaceSession: () => {
      terminalLayoutsByTabId?: ReturnType<PinnedClaudePaneLookup['getPersistedTerminalLayouts']>
    }
  }
  restartOffers?: Pick<TerminalWorkerRestartOffers, 'list'>
  tagSnapshot?: (
    entries: AgentStatusIpcPayload[],
    event: IpcMainInvokeEvent
  ) => AgentStatusIpcPayload[]
}

/** A moved pane's row is under its owner's key; a row holding only a resume id is no status. */
function statusRowsForPanes(paneKeys: readonly unknown[]): AgentStatusIpcPayload[] {
  const keys = paneKeys.filter((key) => typeof key === 'string')
  const owners = new Set(keys.map((key) => agentHookServer.resolvePaneAuthorityOwner(key)))
  return [...owners]
    .flatMap((key) => agentHookServer.getStatusRowsForPaneOrHandle(key))
    .filter((row) => row.providerSessionOnly !== true)
}

// Startup auto-installs hooks; renderer removal would misleadingly revert on the next launch.
export function registerAgentHookHandlers(
  ipc: AgentHookIpcRegistrar,
  runtime?: AgentStatusRuntimeEnrichment &
    Partial<Pick<OrcaRuntimeService, 'resolveWorkspaceIdentity'>> &
    Partial<OwnerWindowAgentStatusRuntime>,
  dependencies: AgentHookHandlerDependencies = {}
): void {
  // Allow safe re-registration independently of the outer module guard.
  ipc.removeHandler?.('agentStatus:getSnapshot')
  ipc.removeHandler?.('agentStatus:inferInterrupt')
  ipc.removeHandler?.('agentStatus:inferQuestionAnswered')
  ipc.removeHandler?.('agentStatus:hasVerifiableAgentProcess')
  ipc.removeHandler?.('agentStatus:getMigrationUnsupportedSnapshot')
  ipc.removeHandler?.('agentStatus:hasRestartOffers')
  registerAgentStatusRowTeardownIpcHandlers(ipc)
  registerAgentPaneAuthorityIpcHandlers(
    {
      ownsPty: createAgentPaneAuthorityOwnership({
        getPtyIdForPaneKey: dependencies.getPtyIdForPaneKey,
        getRuntimeTerminalHandleForPaneKey: (paneKey) =>
          runtime?.getAgentStatusTerminalHandleForPaneKey(paneKey)
      })
    },
    ipc
  )
  const pinnedPaneLookup: PinnedClaudePaneLookup = {
    getLivePtyIdForPaneKey: (paneKey) => dependencies.getPtyIdForPaneKey?.(paneKey),
    getPersistedTerminalLayouts: () =>
      dependencies.sessionStore?.getWorkspaceSession().terminalLayoutsByTabId
  }
  ipc.handle('agentStatus:getSnapshot', (event, paneKeys?: unknown): AgentStatusIpcPayload[] => {
    // Pull after workspace hydration to replay enriched statuses without losing startup rows.
    const rows = Array.isArray(paneKeys)
      ? statusRowsForPanes(paneKeys)
      : agentHookServer.getStatusSnapshot({ excludeEndedProviderSessions: true })
    const entries = rows
      // Same rule as the live push: the renderer's feed bridge owns structured rows for now.
      // The snapshot the owner's window pulls on load follows the rule its live pushes do.
      .filter(
        (entry) => entry.structuredHost === undefined && ownerWindowShowsAgentPane(runtime, entry)
      )
      .map((entry) =>
        withPinnedClaudeAccount(enrichAgentStatusIpcPayload(entry, runtime), pinnedPaneLookup)
      )
    return dependencies.tagSnapshot ? dependencies.tagSnapshot(entries, event) : entries
  })
  ipc.handle('agentStatus:inferInterrupt', (_event, request: unknown): boolean => {
    if (typeof request !== 'object' || request === null) {
      return false
    }
    return agentHookServer.inferInterrupt(request as AgentInterruptInferenceRequest)
  })
  ipc.handle('agentStatus:inferQuestionAnswered', (_event, request: unknown): boolean => {
    if (typeof request !== 'object' || request === null) {
      return false
    }
    return agentHookServer.inferQuestionAnswered(request as AgentQuestionAnsweredInferenceRequest)
  })
  ipc.handle('agentStatus:hasVerifiableAgentProcess', (_event, paneKey: unknown): boolean =>
    typeof paneKey === 'string' ? agentHookServer.hasVerifiableAgentProcess(paneKey) : false
  )
  // Each window asks once it mounts: a push sent before then, or to another window, never reached it.
  ipc.handle(
    'agentStatus:hasRestartOffers',
    (): boolean => (dependencies.restartOffers?.list().length ?? 0) > 0
  )
  ipc.handle('agentStatus:getMigrationUnsupportedSnapshot', (): MigrationUnsupportedPtyEntry[] =>
    getMigrationUnsupportedPtySnapshot().filter((entry) =>
      ownerWindowHearsMigrationNotice(runtime, entry)
    )
  )
}
