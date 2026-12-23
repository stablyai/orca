import { CodexMcpAppCapture } from '../mcp-apps/codex-mcp-apps'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import type { AgentSessionAccountKind } from '../../../../shared/agent-session/failures/agent-session-availability'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type { CodexDispatchEchoes } from '../turns/codex-structured-dispatch-echo'
import { createCodexJournalTranslator } from '../journal/codex-structured-journal-translation'
import type { CodexJournalTranslator } from '../journal/codex-structured-journal-contracts'
import type { CodexSubagentExecutions } from '../background-work/codex-subagent-executions'
import type {
  CodexAcquisitionAttempt,
  CodexSession,
  CodexStructuredSessionAdapterDeps
} from './codex-structured-session-state'
import {
  codexAcceptedSend,
  codexEchoVia
} from '../journal/codex-structured-journal-translation-turns'

export function codexSessionModel(
  sessions: ReadonlyMap<string, CodexSession>,
  sessionId: string,
  connection: CodexAppServerConnection | null | undefined
): string | undefined {
  const session = sessions.get(sessionId)
  if (!connection || session?.connection !== connection) {
    return undefined
  }
  return (
    session.appliedTurnOptions?.model ||
    session.options.get('model') ||
    session.reportedOptions.model
  )
}

export function createCodexSessionJournalTranslator(input: {
  sink: StructuredAgentSessionEventSink | undefined
  account: () => AgentSessionAccountKind | undefined
  model?: () => string | undefined
  localClock: boolean
  sessionId: string
  acquisitionId: string
  deps: CodexStructuredSessionAdapterDeps
  primaryThreadId: () => string | null
  dispatchEchoes: CodexDispatchEchoes
  subagentExecutions: CodexSubagentExecutions
  prompts: CodexAcquisitionAttempt['window']['prompts']
  /** The acquisition's app-server once it opens, for the apps its MCP tool calls render. */
  connection: () => CodexAppServerConnection | null | undefined
  onAuthFailure?: () => void
}): CodexJournalTranslator | null {
  const { sink, account, sessionId, acquisitionId, deps, dispatchEchoes, prompts } = input
  return sink
    ? createCodexJournalTranslator({
        sink,
        account,
        ...(input.model ? { model: input.model } : {}),
        localClock: input.localClock,
        sessionId,
        acquisitionId,
        ...(deps.now ? { now: deps.now } : {}),
        primaryThreadId: input.primaryThreadId,
        dispatchEchoes,
        dispatchRequestOrigin: (clientMessageId) => dispatchEchoes.requestOrigin(clientMessageId),
        dispatchTurnOpener: (threadId, turnId) => dispatchEchoes.turnOpener(threadId, turnId),
        subagentExecutions: input.subagentExecutions,
        mcpApps: new CodexMcpAppCapture(() => {
          const connection = input.connection()
          return connection && !connection.closed
            ? (method, params, options) => connection.request(method, params, options)
            : null
        }),
        bindPromptItemId: (journalItemId, threadId, promptKey, turnId) =>
          prompts.bindJournalItemId(journalItemId, threadId, promptKey, turnId),
        clearPromptTurn: (threadId, turnId) => prompts.clearTurn(threadId, turnId),
        ...(input.onAuthFailure ? { onAuthFailure: input.onAuthFailure } : {}),
        onUserMessageEcho: (clientMessageId, providerIdentity) => {
          // Read before settling: settling forgets how the send was written.
          const via = codexEchoVia(dispatchEchoes, clientMessageId, providerIdentity)
          // Duplicate exact echoes retry receipt persistence while the send remains unsettled.
          dispatchEchoes.settle(clientMessageId)
          deps.onDispatchSettledLate?.({
            sessionId,
            clientMessageId,
            ...codexAcceptedSend(sessionId, providerIdentity, via)
          })
        }
      })
    : null
}
