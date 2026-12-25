import { CodexMcpAppCapture } from '../mcp-apps/codex-mcp-apps'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import type { AgentSessionAccountKind } from '../../../../shared/agent-session/failures/agent-session-availability'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import {
  createCodexDispatchEchoes,
  type CodexDispatchEchoes
} from '../turns/codex-structured-dispatch-echo'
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
  codexEchoedSend,
  codexEchoVia
} from '../journal/codex-structured-journal-translation-turns'

export function createCodexSessionDispatchEchoes(
  sessionId: string,
  deps: CodexStructuredSessionAdapterDeps,
  session: () => CodexSession | undefined
) {
  const budgetReceipt = (clientMessageId: string, identity: AgentJournalItemIdentity): void => {
    if (identity.provider === 'codex') {
      session()?.budgetTurnModels?.bindRequest(clientMessageId, identity.threadId, identity.turnId)
    }
  }
  const dispatchEchoes = createCodexDispatchEchoes(
    () => deps.onHeldSendsChanged?.({ sessionId }),
    (clientMessageId, providerIdentity) => {
      budgetReceipt(clientMessageId, providerIdentity)
      deps.onDispatchSettledLate?.(
        codexEchoedSend(sessionId, clientMessageId, providerIdentity, dispatchEchoes)
      )
    }
  )
  return { dispatchEchoes, budgetReceipt }
}

export function createCodexSessionJournalTranslator(input: {
  sink: StructuredAgentSessionEventSink | undefined
  account: () => AgentSessionAccountKind | undefined
  budgetModel: (threadId: string, turnId: string | null) => string | undefined
  budgetReceipt: (clientMessageId: string, identity: AgentJournalItemIdentity) => void
  session: () => CodexSession | undefined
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
        budgetMeter: true,
        budgetModel: input.budgetModel,
        account,
        model: () => {
          const session = input.session()
          return session && session.connection === input.connection()
            ? (session.appliedTurnOptions?.model ?? session.options.get('model'))
            : undefined
        },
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
          input.budgetReceipt(clientMessageId, providerIdentity)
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
