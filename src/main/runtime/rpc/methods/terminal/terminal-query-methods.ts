import {
  callerTakesTabList,
  resolveTabListTarget
} from '../../../session-tabs/person/person-workspace-target'
import { defineMethod } from '../../core'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import { remoteFileContentBudget } from '../files/files-remote-content-budget'
import { remoteRpcResultExceedsContentBudget } from '../../../../../shared/remote-runtime/rpc/remote-rpc-content-budget'
import { agentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
import {
  formatOrcaSessionAddress,
  type OrcaSessionAddress
} from '../../../../../shared/agent-session/identity/orca-session-address'
import {
  TerminalAgentId,
  TerminalAgentStatus,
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
import type { OrcaRuntimeService } from '../../../orca-runtime'
import {
  isFramedTerminalComposerEmpty,
  readTerminalComposerTypedText
} from '#shared/terminal/input/terminal-composer-draft'
import { readsAgentInputBox } from '#shared/agent-session/view/unsent-terminal-input'
import { isClientOnlyUnverifiableInspection } from '#shared/terminal/pty/lifecycle/terminal-process-inspection'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

/** Whether a screen read can't tell all the composer holds: text only its agent's own reader sees, a
 *  box scrolled out of view, or no readable box. */
async function isDraftIncomplete(
  runtime: OrcaRuntimeService,
  handle: string,
  draft: string | undefined
): Promise<boolean> {
  const ptyId = runtime.parts.input.handlePtyId(handle)
  if (!ptyId) {
    return false
  }
  const held = draft ? null : await runtime.parts.input.readUnsentText(ptyId)
  const cursor = runtime.parts.screens.readCaughtUpCursor(ptyId)
  if (readTerminalComposerTypedText(cursor) !== null) {
    return false
  }
  return (
    held !== false ||
    (readsAgentInputBox(runtime.parts.agents.getPaneTerminalAgent(ptyId) ?? '') &&
      !isFramedTerminalComposerEmpty(cursor))
  )
}

export const TERMINAL_QUERY_METHODS = [
  defineMethod({
    name: 'terminal.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'filtered', hostWindow: 'none' } },
    params: TerminalListParams,
    handler: async (params, { runtime, callerScope }) => {
      // Main places the swept workspace's live terminals itself, so this listing
      // names their panes and the window's sweep only reads it.
      if (params.placeUnshownLiveTerminals && params.worktree) {
        await runtime.parts.queries.placeUnshownLiveTerminalsOf(params.worktree)
      }
      const includePreview = params.includePreview !== false
      const result = await runtime.parts.queries.listTerminals(params.worktree, params.limit, {
        handles: params.handles,
        requireFreshPtyLiveness: params.requireFreshPtyLiveness,
        includeVisualLayouts: params.includeVisualLayouts,
        // A teammate lists their own terminals in their agent's Home, the host's everywhere else.
        takes: (filedIn) =>
          callerTakesTabList(runtime.parts.bots.records.list(), filedIn, callerScope),
        alternateScreenGridPreviews: includePreview
      })
      if (includePreview && !params.includeAttention) {
        return result
      }
      return {
        ...result,
        terminals: result.terminals.map(({ preview, ...terminal }) => ({
          ...terminal,
          ...(includePreview ? { preview } : {}),
          ...(params.includeAttention && terminal.ptyId
            ? { attention: runtime.parts.views.getTerminalAttention(terminal.ptyId) }
            : {})
        }))
      }
    }
  }),
  defineMethod({
    name: 'terminal.resolveActive',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalResolveActive,
    handler: async (params, { runtime }) => ({
      handle: await runtime.parts.queries.resolveActiveTerminal(
        params.worktree,
        params.requireUnambiguous ? { requireUnambiguous: true } : {}
      )
    })
  }),
  defineMethod({
    name: 'terminal.resolvePane',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalResolvePane,
    handler: async (params, { runtime }) => {
      const terminal = runtime.parts.queries.resolveTerminalPane(params.paneKey, params.worktreeId)
      if (!params.conversationId) {
        return { terminal }
      }
      return {
        terminal,
        conversationCameFromPane: await agentHookServer.paneConversationCameFrom(
          params.paneKey,
          params.conversationId
        )
      }
    }
  }),
  defineMethod({
    // The id lives with the pane's hook server, so a failed earlier commit is retried here.
    name: 'terminal.agentId',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalAgentId,
    handler: async (
      params,
      { runtime, callerScope }
    ): Promise<{ orcaSessionId: OrcaSessionAddress | null }> => {
      // The caller's own list in the workspace: a teammate's sleeping pane is saved in theirs.
      const { list } = resolveTabListTarget(
        runtime.parts.bots.records.list(),
        params.worktreeId,
        callerScope
      )
      // Re-read on each look: the pane may wake or sleep while the worker answers.
      const id = await agentHookServer.resolvePaneAgentId(
        params.paneKey,
        () =>
          runtime.parts.sessions.getWorkspaceSessionForWorktree(list)
            ?.sleepingAgentSessionsByPaneKey?.[params.paneKey]
      )
      return { orcaSessionId: id ? formatOrcaSessionAddress(id) : null }
    }
  }),
  defineMethod({
    name: 'terminal.recoverPane',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalRecoverPane,
    handler: async (params, { runtime }): Promise<RpcResultByMethod['terminal.recoverPane']> => ({
      terminal: await runtime.parts.queries.terminalPaneRecovery.recover(
        params.paneKey,
        params.worktreeId,
        params.expectedTerminal
      )
    })
  }),
  defineMethod({
    name: 'terminal.show',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalHandle,
    handler: async (params, { runtime }) => ({
      terminal: await runtime.parts.queries.showTerminal(params.terminal)
    })
  }),
  defineMethod({
    // Read identity only: structured workers have no writable terminal, so never return terminal.show's shape.
    name: 'terminal.resolveIdentity',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalHandle,
    handler: async (params, { runtime }) => ({
      identity: runtime.parts.records.resolveTerminalIdentity(params.terminal)
    })
  }),
  defineMethod({
    name: 'terminal.read',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalRead,
    handler: async (params, { runtime }) => {
      const terminal = await runtime.parts.queries.readTerminal(params.terminal, {
        cursor: params.cursor,
        limit: params.limit,
        screen: params.screen
      })
      return {
        terminal:
          params.screen && (await isDraftIncomplete(runtime, params.terminal, terminal.draft))
            ? { ...terminal, draftIncomplete: true as const }
            : terminal
      }
    }
  }),
  defineMethod({
    name: 'terminal.inspectProcess',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalInspectProcess,
    handler: async (params, { runtime, callerScope, plugin }) => {
      const options = {
        ...(params.expectedIncarnationId
          ? { expectedIncarnationId: params.expectedIncarnationId }
          : {}),
        ...(params.scanChildProcesses === true ? { scanChildProcesses: true } : {}),
        ...(params.includeForegroundCommandLines === true
          ? { includeForegroundCommandLines: true }
          : {})
      }
      const inspected = runtime.parts.records.getTerminalProcessIncarnation(params.terminal)
      const process = await runtime.parts.queries.inspectTerminalProcess(
        params.terminal,
        Object.keys(options).length > 0 ? options : undefined
      )
      // Only the owner's own windows list the accounts these ids belong to.
      if (
        callerScope?.kind !== 'runtime-paired' ||
        plugin ||
        isClientOnlyUnverifiableInspection(process)
      ) {
        return { process }
      }
      const codexAccount = await runtime.parts.queries
        .readTerminalCodexAccount(params.terminal, inspected)
        // The terminal may be replaced meanwhile; the finished inspection still stands.
        .catch(() => null)
      return { process: codexAccount ? { ...process, codexAccount } : process }
    }
  }),
  defineMethod({
    name: 'terminal.isRunningAgent',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalHandle,
    handler: async (params, { runtime }) => ({
      isRunningAgent: await runtime.parts.agents.isTerminalRunningAgent(params.terminal)
    })
  }),
  defineMethod({
    name: 'terminal.agentStatus',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalAgentStatus,
    handler: async (params, { runtime }) => ({
      agentStatus: await runtime.parts.agents.getTerminalAgentStatus(params.terminal, {
        retryForegroundWrappers: params.retryForegroundWrappers
      })
    })
  }),
  defineLayoutWriteMethod({
    name: 'terminal.rename',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalRename,
    handler: async (params, { runtime }) => ({
      rename: await runtime.parts.queries.renameTerminal(params.terminal, params.title || null)
    })
  }),
  defineLayoutWriteMethod({
    name: 'terminal.setPaneTitle',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalSetPaneTitle,
    handler: async (params, { runtime }) => ({
      paneTitle: await runtime.parts.queries.setPaneTitle(params.terminal, params.title)
    })
  }),
  defineMethod({
    name: 'terminal.clearBuffer',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalHandle,
    handler: async (params, { runtime }) => ({
      clear: await runtime.parts.screens.clearTerminalBuffer(params.terminal)
    })
  }),
  defineMethod({
    name: 'terminal.resetInputModes',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalHandle,
    handler: async (params, { runtime }) => ({
      reset: await runtime.parts.screens.resetTerminalInputModes(params.terminal)
    })
  }),
  defineMethod({
    name: 'terminal.readKittyFile',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalReadKittyFile,
    handler: async (params, { runtime, signal, clientKind, requestId }) => {
      const result = await runtime.parts.queries.kittyFiles.read(params.terminal, params, signal)
      const budget = remoteFileContentBudget(clientKind, requestId)
      if (budget !== undefined && remoteRpcResultExceedsContentBudget(result, budget)) {
        throw new Error('Kitty image file exceeds the connection reply limit')
      }
      return result
    }
  })
]
