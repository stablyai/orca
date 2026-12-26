import { codexAcquireCatalogListing } from '../catalog/codex-structured-catalog-entry'
import { readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import { noteAllowanceProgress } from '../../../rate-limits/providers/codex/codex-allowance'
import { currentCodexLogin } from '../launch/codex-refill-login'
import { isCodexSessionAuthRetired } from '../launch/codex-auth-retirement'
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

export function createCodexSessionJournalTranslator(input: {
  sink: StructuredAgentSessionEventSink | undefined
  account: () => AgentSessionAccountKind | undefined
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
  let started: { turnId: string | null; model?: string | null } | undefined
  return sink
    ? createCodexJournalTranslator({
        sink,
        account,
        model: () => {
          const session = input.session()
          return session && session.connection === input.connection()
            ? (session.appliedTurnOptions?.model ?? session.options.get('model'))
            : undefined
        },
        localClock: input.localClock,
        onRefillProgress: ({ threadId, method, params }) => {
          if (
            method !== 'item/agentMessage/delta' ||
            threadId !== input.primaryThreadId() ||
            !params ||
            typeof params !== 'object' ||
            !('delta' in params) ||
            typeof params.delta !== 'string' ||
            !params.delta.trim()
          ) {
            return
          }
          const turnId = readCodexTurnId(params)
          if (!turnId) {
            return
          }
          const s = input.session()
          const reply = s?.refillTurn
          if (
            s?.connection === input.connection() &&
            reply?.threadId === threadId &&
            reply.turnId === turnId &&
            started?.turnId === turnId
          ) {
            noteAllowanceProgress(reply.messageId)
          }
        },
        onRefillTurnStarted: (turnId) => {
          started = { turnId, model: input.session()?.appliedTurnOptions?.model }
        },
        refillTurn: (threadId, turnId) => {
          const session = input.session()
          const reply = session?.refillTurn
          // An explicit model is temporarily absent from applied options in the reply's stdout batch.
          const model = session?.appliedTurnOptions?.model ?? reply?.model
          if (
            !threadId ||
            !turnId ||
            !model ||
            started?.turnId !== turnId ||
            (started.model && started.model !== model) ||
            (reply
              ? reply.threadId !== threadId || reply.turnId !== turnId || reply.model !== model
              : !started.model) ||
            !session ||
            session.ended ||
            session.threadId !== threadId ||
            session.acquisitionGeneration !== acquisitionId ||
            session.connection !== input.connection() ||
            session.connection.relay?.reattached ||
            session.connection.relay?.rebuilt ||
            session.connection.relay?.replaying?.() ||
            session.auth?.unverified ||
            isCodexSessionAuthRetired(session)
          ) {
            return
          }
          const launch = session.launchAccount
          return launch?.refill &&
            launch.route === 'managed' &&
            launch.refill.login === currentCodexLogin(launch.codexHome, launch.accountId)
            ? {
                ...launch.refill,
                model,
                usedAllowance: reply?.usedAllowance,
                listed: codexAcquireCatalogListing(session.catalogAccess, true)?.models.some(
                  (m) => m.id === model
                )
              }
            : undefined
        },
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
