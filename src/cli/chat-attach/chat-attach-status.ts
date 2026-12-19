import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import { normalizeAgentReference } from '../tab-reference/copied-tab-reference'
import type { AgentShowResult } from '../../shared/agent-conversations/agent-conversation-contracts'
import type {
  AgentSessionAwaitedQuestion,
  AgentSessionStatusEvent,
  AgentSessionStatusSummary
} from '../../shared/agent-session/agent-session-wire'
import {
  AGENT_SESSION_LIVE_TEXT_VIEWER_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUESTION_ANSWERS_RUNTIME_CAPABILITY,
  AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY,
  AGENT_SESSION_TEXT_APPEND_RUNTIME_CAPABILITY,
  AGENT_SESSION_TOOL_OUTPUT_APPEND_RUNTIME_CAPABILITY
} from '../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { AGENT_SESSION_CONVERSATION_STOP_RUNTIME_CAPABILITY } from '../../shared/agent-session/lifecycle/stopping/agent-session-stop-capabilities'
import { agentSessionTextAppendRequest } from '../../shared/agent-session/view/live-read/agent-session-text-append'
import {
  isStructuredAgentSessionAsyncQuestionRow,
  newestOpenStructuredAgentSessionAsyncQuestion,
  structuredAgentSessionAwaitsAnswer
} from '../../shared/agent-session/view/structured-agent-session-async-questions'
import { projectStructuredAgentSessionMessages } from '../../shared/agent-session/view/structured-agent-session-message-projection'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { isDeliveredNativeChatUserMessage } from '../../shared/native-chat/input/questions/native-chat-ask-answer'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { chatPaneKeySessionId } from '../../shared/agent-session/view/chat-pane-address'
import type { StructuredAgentSessionState } from '../../shared/agent-session/view/live-read/structured-agent-session-reducer'
import { ANSI, sanitizeTerminalText } from './chat-attach-ansi'
import { isUnsupportedLocalStreamError } from './chat-attach-rpc'

export type ChatAttachTarget = {
  sessionId: string
  orcaSessionId: string
  title: string | null
  agent: string | null
  workspace: string | null
  repo: string | null
  isOpen: boolean
  hostCapabilities: ReadonlySet<string>
}

export async function resolveChatAttachTarget(
  client: RuntimeClient,
  rawSessionId: string
): Promise<ChatAttachTarget> {
  const [response, statusRes] = await Promise.all([
    client
      .call<AgentShowResult>('agent.show', { id: normalizeAgentReference(rawSessionId) })
      .catch((error: unknown) => {
        if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
          throw new RuntimeClientError(
            'incompatible_runtime',
            'Update Orca on this host for `orca chat attach`.'
          )
        }
        throw error
      }),
    client.call<RuntimeStatus>('status.get', undefined).catch((error: unknown) => {
      if (
        (error instanceof RuntimeClientError || error instanceof RuntimeRpcFailureError) &&
        error.code === 'method_not_found'
      ) {
        return null
      }
      throw error
    })
  ])
  const { orcaSessionId, kind, places, activeSessionId } = response.result
  if (kind === 'terminal') {
    throw new RuntimeClientError(
      'agent_terminal_unsupported',
      `Agent ${orcaSessionId} is a terminal agent, not a native Orca Chat. Use \`orca agent read ${orcaSessionId}\` or switch it to Chat in Orca.`
    )
  }
  const place = places[0]
  return {
    sessionId:
      (place ? chatPaneKeySessionId(place.paneKey) : null) ?? activeSessionId ?? orcaSessionId,
    orcaSessionId,
    title: place?.title ?? null,
    agent: place?.agent ?? null,
    workspace: place?.workspace ?? null,
    repo: place?.repo ?? null,
    isOpen: places.length > 0,
    hostCapabilities: new Set(statusRes?.result.capabilities ?? [])
  }
}

export function createChatAttachStatusMonitor(args: {
  client: RuntimeClient
  sessionId: string
  onUpdate: () => void
}) {
  const { client, sessionId, onUpdate } = args
  let hostSkippedThrough: string | undefined
  let hostAwaitsQuestion: AgentSessionAwaitedQuestion | undefined
  let disposed = false
  let unsubscribe: (() => void) | null = null
  let retryTimer: NodeJS.Timeout | null = null
  let attempt = 0

  const clearCached = (): void => {
    if (hostSkippedThrough !== undefined || hostAwaitsQuestion !== undefined) {
      hostSkippedThrough = undefined
      hostAwaitsQuestion = undefined
      onUpdate()
    }
  }

  const applySummary = (summary: AgentSessionStatusSummary): void => {
    if (summary.sessionId !== sessionId) {
      return
    }
    hostSkippedThrough = summary.asyncQuestionsSkippedThrough
    hostAwaitsQuestion = summary.awaitsAnswer ? summary.awaitsQuestion : undefined
    onUpdate()
  }

  const scheduleReconnect = (): void => {
    if (disposed || retryTimer) {
      return
    }
    clearCached()
    const delayMs = Math.min(15_000, 1_000 * 2 ** Math.min(attempt, 4))
    attempt += 1
    retryTimer = setTimeout(() => {
      retryTimer = null
      connect()
    }, delayMs)
  }

  const connect = (): void => {
    if (disposed) {
      return
    }
    void client
      .subscribe<AgentSessionStatusEvent>('agentSession.subscribeStatus', undefined, {
        onResponse: (res) => {
          if (!res.ok) {
            return
          }
          attempt = 0
          const ev = res.result
          if (ev.type === 'snapshot') {
            const match = ev.sessions.find((s) => s.sessionId === sessionId)
            if (match) {
              applySummary(match)
            } else {
              clearCached()
            }
          } else if (ev.type === 'status') {
            applySummary(ev.session)
          } else if (ev.type === 'removed' && ev.sessionIds.includes(sessionId)) {
            clearCached()
          }
        },
        onError: (err) => {
          unsubscribe = null
          if (!isUnsupportedLocalStreamError(err)) {
            scheduleReconnect()
          }
        },
        onClose: () => {
          unsubscribe = null
          scheduleReconnect()
        }
      })
      .then((sub) => {
        if (disposed) {
          sub.unsubscribe()
        } else {
          unsubscribe = sub.unsubscribe
        }
      })
      .catch((err: unknown) => {
        if (!isUnsupportedLocalStreamError(err)) {
          scheduleReconnect()
        }
      })
  }

  connect()

  return {
    getHostSkippedThrough: () => hostSkippedThrough,
    getHostAwaitsQuestion: () => hostAwaitsQuestion,
    dispose: () => {
      disposed = true
      clearTimeout(retryTimer ?? undefined)
      retryTimer = null
      unsubscribe?.()
      unsubscribe = null
    }
  }
}

export function readChatAttachCapabilities(caps: ReadonlySet<string>) {
  return {
    queueSupported: caps.has(AGENT_SESSION_QUEUED_MESSAGES_RUNTIME_CAPABILITY),
    questionAnswersSupported: caps.has(AGENT_SESSION_QUESTION_ANSWERS_RUNTIME_CAPABILITY),
    conversationStopSupported: caps.has(AGENT_SESSION_CONVERSATION_STOP_RUNTIME_CAPABILITY),
    liveTextViewerSupported: caps.has(AGENT_SESSION_LIVE_TEXT_VIEWER_RUNTIME_CAPABILITY),
    textAppend:
      agentSessionTextAppendRequest({
        textAppend: caps.has(AGENT_SESSION_TEXT_APPEND_RUNTIME_CAPABILITY),
        toolOutputAppend: caps.has(AGENT_SESSION_TOOL_OUTPUT_APPEND_RUNTIME_CAPABILITY)
      }) ?? undefined
  }
}

export function selectOpenAsyncQuestion(args: {
  items: readonly AgentJournalRenderItem[]
  submissions: readonly AgentJournalSubmission[]
  hostAwaitsQuestion: AgentSessionAwaitedQuestion | undefined
  hostSkippedThrough: string | undefined
  skippedAsyncItemId: string | null
}): { itemId: string; text: string } | undefined {
  let open = newestOpenStructuredAgentSessionAsyncQuestion(args.items, args.submissions)
  if (!open && args.hostAwaitsQuestion?.text) {
    const msgs = projectStructuredAgentSessionMessages(
      args.items.filter(isStructuredAgentSessionAsyncQuestionRow),
      [],
      args.submissions
    )
    if (
      !msgs.some(
        (m) => m.id === args.hostAwaitsQuestion?.itemId || isDeliveredNativeChatUserMessage(m)
      )
    ) {
      open = args.hostAwaitsQuestion
    }
  }
  if (!open || open.itemId === args.skippedAsyncItemId) {
    return undefined
  }
  return structuredAgentSessionAwaitsAnswer(open, args.hostSkippedThrough) ? open : undefined
}

export function formatStatusLine(args: {
  state: StructuredAgentSessionState
  working: boolean
  contactLost: boolean
  failedFinally: boolean
  stopping: boolean
  notice: string | null
}): string {
  const { state, working, contactLost, failedFinally, stopping, notice } = args
  const safe = (v: string) => sanitizeTerminalText(v, true)
  const primary =
    state.status === 'error' && failedFinally
      ? `${ANSI.red}Error: ${safe(state.error ?? 'read failed')}${ANSI.reset}`
      : contactLost
        ? `${ANSI.yellow}◌ Reconnecting…${state.error ? ` (${safe(state.error)})` : ''}${ANSI.reset}`
        : state.status === 'loading'
          ? `${ANSI.dim}Loading…${ANSI.reset}`
          : state.status === 'error'
            ? `${ANSI.red}Error: ${safe(state.error ?? 'read failed')}${ANSI.reset}`
            : stopping
              ? `${ANSI.yellow}Stopping…${ANSI.reset}`
              : working
                ? `${ANSI.green}● working${ANSI.reset}`
                : `${ANSI.dim}○ idle${ANSI.reset}`
  const parts = [primary]
  const queued = state.queuedMessages ?? []
  const returned = queued.filter((m) => m.state === 'returned' || m.paused)
  const waitingCount = queued.length - returned.length
  if (returned.length > 0) {
    const firstReason = returned.find((m) => m.returnedReason)?.returnedReason
    parts.push(
      `${ANSI.red}${returned.length} held/returned${firstReason ? ` (${safe(firstReason)})` : ''}${ANSI.reset}`
    )
  }
  if (waitingCount > 0) {
    parts.push(
      `${ANSI.yellow}${waitingCount} queued${state.queuePause ? ' (paused)' : ''}${ANSI.reset}`
    )
  } else if (state.queuePause) {
    parts.push(`${ANSI.yellow}queue paused${ANSI.reset}`)
  }
  if (notice) {
    parts.push(`${ANSI.yellow}${safe(notice)}${ANSI.reset}`)
  }
  return parts.join(' · ')
}
