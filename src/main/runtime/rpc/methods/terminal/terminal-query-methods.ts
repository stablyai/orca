import { defineMethod } from '../../core'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { remoteFileContentBudget } from '../files/files-remote-content-budget'
import { remoteRpcResultExceedsContentBudget } from '../../../../../shared/remote-runtime/rpc/remote-rpc-content-budget'
import { agentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
import { getFencedMailboxTargetPublisher } from '../../../orchestration/fenced-mailbox-runtime'
import {
  formatOrcaSessionAddress,
  type OrcaSessionAddress
} from '../../../../../shared/agent-session/identity/orca-session-address'
import {
  TerminalAgentId,
  TerminalHandle,
  TerminalInspectProcess,
  TerminalListParams,
  TerminalRead,
  TerminalReadKittyFile,
  TerminalRecoverPane,
  TerminalRename,
  TerminalResolveActive,
  TerminalResolvePane,
  TerminalSetPaneTitle
} from '../../../../../shared/rpc-contract/terminal/terminal-unary-params'

export const TERMINAL_QUERY_METHODS = [
  defineMethod({
    name: 'terminal.list',
    permission: 'workspace',
    params: TerminalListParams,
    handler: async (params, { runtime, caller, callerScope, pairedDeviceId, plugin }) => {
      // Switch point: main places the swept workspace's live terminals itself, so this listing
      // names their panes and the window's sweep only reads it.
      if (ORCA_LAYOUT_OWNER_IS_MAIN && params.placeUnshownLiveTerminals && params.worktree) {
        await runtime.placeUnshownLiveTerminalsOf(params.worktree)
      }
      const result = await runtime.listTerminals(params.worktree, params.limit, {
        handles: params.handles,
        requireFreshPtyLiveness: params.requireFreshPtyLiveness,
        includeVisualLayouts: params.includeVisualLayouts
      })
      const publishTarget =
        caller?.kind === 'local-cli' && callerScope?.kind === 'owner' && !pairedDeviceId && !plugin
          ? getFencedMailboxTargetPublisher(runtime)
          : undefined
      if (params.includePreview !== false && !params.includeAttention && !publishTarget) {
        return result
      }
      return {
        ...result,
        terminals: result.terminals.map(({ preview, ...terminal }) => {
          const mailboxRef = publishTarget?.({ ...terminal, preview })
          return {
            ...terminal,
            ...(params.includePreview !== false ? { preview } : {}),
            ...(params.includeAttention && terminal.ptyId
              ? { attention: runtime.getTerminalAttention(terminal.ptyId) }
              : {}),
            ...(mailboxRef ? { mailboxRef } : {})
          }
        })
      }
    }
  }),
  defineMethod({
    name: 'terminal.resolveActive',
    permission: 'workspace',
    params: TerminalResolveActive,
    handler: async (params, { runtime }) => ({
      handle: await runtime.resolveActiveTerminal(
        params.worktree,
        params.requireUnambiguous ? { requireUnambiguous: true } : {}
      )
    })
  }),
  defineMethod({
    name: 'terminal.resolvePane',
    permission: 'workspace',
    params: TerminalResolvePane,
    handler: async (params, { runtime }) => ({
      terminal: runtime.resolveTerminalPane(params.paneKey, params.worktreeId)
    })
  }),
  defineMethod({
    // The id lives with the pane's hook server, so a failed earlier commit is retried here.
    name: 'terminal.agentId',
    permission: 'workspace',
    params: TerminalAgentId,
    handler: async (params, { runtime }): Promise<{ orcaSessionId: OrcaSessionAddress | null }> => {
      // Re-read on each look: the pane may wake or sleep while the worker answers.
      const id = await agentHookServer.resolvePaneAgentId(
        params.paneKey,
        () =>
          runtime.getWorkspaceSessionForWorktree(params.worktreeId)
            ?.sleepingAgentSessionsByPaneKey?.[params.paneKey]
      )
      return { orcaSessionId: id ? formatOrcaSessionAddress(id) : null }
    }
  }),
  defineMethod({
    name: 'terminal.recoverPane',
    permission: 'workspace',
    params: TerminalRecoverPane,
    handler: async (params, { runtime }) => ({
      terminal: await runtime.recoverTerminalPane(
        params.paneKey,
        params.worktreeId,
        params.expectedTerminal
      )
    })
  }),
  defineMethod({
    name: 'terminal.show',
    permission: 'workspace',
    params: TerminalHandle,
    handler: async (params, { runtime }) => ({
      terminal: await runtime.showTerminal(params.terminal)
    })
  }),
  defineMethod({
    // Read identity only: structured workers have no writable terminal, so never return terminal.show's shape.
    name: 'terminal.resolveIdentity',
    permission: 'workspace',
    params: TerminalHandle,
    handler: async (params, { runtime }) => ({
      identity: runtime.resolveTerminalIdentity(params.terminal)
    })
  }),
  defineMethod({
    name: 'terminal.read',
    permission: 'workspace',
    params: TerminalRead,
    handler: async (params, { runtime }) => ({
      terminal: await runtime.readTerminal(params.terminal, {
        cursor: params.cursor,
        limit: params.limit,
        screen: params.screen
      })
    })
  }),
  defineMethod({
    name: 'terminal.inspectProcess',
    permission: 'workspace',
    params: TerminalInspectProcess,
    handler: async (params, { runtime }) => {
      const options = {
        ...(params.expectedIncarnationId
          ? { expectedIncarnationId: params.expectedIncarnationId }
          : {}),
        ...(params.scanChildProcesses === true ? { scanChildProcesses: true } : {})
      }
      return {
        process: await runtime.inspectTerminalProcess(
          params.terminal,
          Object.keys(options).length > 0 ? options : undefined
        )
      }
    }
  }),
  defineMethod({
    name: 'terminal.isRunningAgent',
    permission: 'workspace',
    params: TerminalHandle,
    handler: async (params, { runtime }) => ({
      isRunningAgent: await runtime.isTerminalRunningAgent(params.terminal)
    })
  }),
  defineMethod({
    name: 'terminal.agentStatus',
    permission: 'workspace',
    params: TerminalHandle,
    handler: async (params, { runtime }) => ({
      agentStatus: await runtime.getTerminalAgentStatus(params.terminal)
    })
  }),
  defineMethod({
    name: 'terminal.rename',
    permission: 'workspace',
    params: TerminalRename,
    handler: async (params, { runtime }) => ({
      rename: await runtime.renameTerminal(params.terminal, params.title || null)
    })
  }),
  defineMethod({
    name: 'terminal.setPaneTitle',
    permission: 'workspace',
    params: TerminalSetPaneTitle,
    handler: async (params, { runtime }) => ({
      paneTitle: await runtime.setPaneTitle(params.terminal, params.title)
    })
  }),
  defineMethod({
    name: 'terminal.clearBuffer',
    permission: 'workspace',
    params: TerminalHandle,
    handler: async (params, { runtime }) => ({
      clear: await runtime.clearTerminalBuffer(params.terminal)
    })
  }),
  defineMethod({
    name: 'terminal.resetInputModes',
    permission: 'workspace',
    params: TerminalHandle,
    handler: async (params, { runtime }) => ({
      reset: await runtime.resetTerminalInputModes(params.terminal)
    })
  }),
  defineMethod({
    name: 'terminal.readKittyFile',
    permission: 'workspace',
    params: TerminalReadKittyFile,
    handler: async (params, { runtime, signal, clientKind, requestId }) => {
      const result = await runtime.readKittyFile(params.terminal, params, signal)
      const budget = remoteFileContentBudget(clientKind, requestId)
      if (budget !== undefined && remoteRpcResultExceedsContentBudget(result, budget)) {
        throw new Error('Kitty image file exceeds the connection reply limit')
      }
      return result
    }
  })
]
