// Transient ACP tool-call metadata tracker and lifecycle helpers for MCP Apps capture.
import { BoundedMap } from '../../../shared/collections/bounded-map'
import type { AgentJournalItemIdentity } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type {
  AgentJournalMessageItem,
  AgentJournalToolCallItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalDispatchRejection } from '../../../shared/agent-session/failures/agent-session-failure-words'
import { acpCommandName } from '../../../shared/agent-session/requests/acp-command-text'
import { botToolRelay } from '../../bots/tool-relay/bot-tool-relay'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { StructuredAgentSessionItemAppendOptions } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type { AgentSessionPrependedContext } from '../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import { peekMcpAppModelContext } from '../../native-chat/mcp-apps/mcp-app-model-context'
import type {
  ContentBlock,
  SessionUpdate,
  ToolCallContent,
  ToolCallUpdate
} from '../generated/acp-protocol.generated'
import { acpDispatchPrompt } from '../turns/acp-prompt-content'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { AcpMcpAppRelay } from './acp-mcp-app-capture'

export type AcpCompletedToolAppMeta = {
  rawName?: string | null
  title?: string | null
  meta?: Record<string, unknown> | null
  wholeInput?: unknown
  rawOutput?: unknown
  content?: readonly ToolCallContent[] | null
}

export type AcpToolCallClosedHandler = (closed: {
  body: AgentJournalToolCallItem
  meta: AcpCompletedToolAppMeta | undefined
  identity: AgentJournalItemIdentity
  options: StructuredAgentSessionItemAppendOptions
}) => void

/** Builds completion metadata merged across opening and closing ACP tool-call updates. */
export function buildAcpCompletedToolAppMeta(
  update: ToolCallUpdate,
  raw: ToolCallUpdate,
  previous?: Pick<AcpCompletedToolAppMeta, 'rawName' | 'title' | 'meta'>,
  wholeInput?: unknown
): AcpCompletedToolAppMeta {
  const rawName = update.name ?? raw.name ?? previous?.rawName
  const title = update.title ?? raw.title ?? previous?.title
  const meta = update._meta ?? raw._meta ?? previous?.meta
  const rawOutput = update.rawOutput !== undefined ? update.rawOutput : raw.rawOutput
  const content = update.content !== undefined ? update.content : raw.content
  return {
    ...(rawName !== undefined ? { rawName } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(meta !== undefined ? { meta } : {}),
    ...(wholeInput !== undefined ? { wholeInput } : {}),
    ...(rawOutput !== undefined ? { rawOutput } : {}),
    ...(content !== undefined ? { content } : {})
  }
}

/** Tracks running and completed ACP tool-call metadata for async MCP App snapshot capture. */
export class AcpToolAppMetaTracker {
  private readonly running = new Map<
    string,
    Pick<AcpCompletedToolAppMeta, 'rawName' | 'title' | 'meta'>
  >()
  private readonly completed = new BoundedMap<string, AcpCompletedToolAppMeta>({ maxEntries: 128 })

  observe(
    update: ToolCallUpdate,
    raw: ToolCallUpdate,
    state: 'running' | 'completed' | 'failed',
    retain: boolean,
    wholeInput?: unknown
  ): void {
    const appMeta = buildAcpCompletedToolAppMeta(
      update,
      raw,
      this.running.get(update.toolCallId),
      wholeInput
    )
    if (state === 'running' && retain) {
      this.running.set(update.toolCallId, {
        ...(appMeta.rawName !== undefined ? { rawName: appMeta.rawName } : {}),
        ...(appMeta.title !== undefined ? { title: appMeta.title } : {}),
        ...(appMeta.meta !== undefined ? { meta: appMeta.meta } : {})
      })
      return
    }
    this.running.delete(update.toolCallId)
    if (state === 'completed') {
      this.completed.set(update.toolCallId, appMeta)
    }
  }

  takeCompleted(toolCallId: string | undefined): AcpCompletedToolAppMeta | undefined {
    if (toolCallId === undefined) {
      return undefined
    }
    const meta = this.completed.get(toolCallId)
    if (meta !== undefined) {
      this.completed.delete(toolCallId)
    }
    return meta
  }

  clear(): void {
    this.running.clear()
    this.completed.clear()
  }
}

/** Bridges assembler `onItemClose` callbacks into `AcpToolCallClosedHandler`. */
export function acpLaneItemCloseHandler(
  appMeta: AcpToolAppMetaTracker,
  isLive: () => boolean,
  onToolCallClosed?: AcpToolCallClosedHandler
) {
  if (!onToolCallClosed) {
    return {}
  }
  return {
    onItemClose: ({
      event,
      identity,
      options
    }: {
      event: Extract<ProviderTimelineEvent, { type: 'item.close' }>
      identity: AgentJournalItemIdentity
      options: StructuredAgentSessionItemAppendOptions
    }) => {
      if (event.body.kind === 'tool-call' && isLive()) {
        onToolCallClosed({
          body: event.body,
          meta: appMeta.takeCompleted(event.body.callId),
          identity,
          options
        })
      }
    }
  }
}

export function clearAcpMcpAppSession(relay: AcpMcpAppRelay | undefined, sessionId: string): void {
  ;(relay ?? botToolRelay).mcpApps.clearSession(sessionId)
}

/** Observes tool-call updates emitted by `acpSessionUpdate` for MCP Apps correlation. */
export function observeAcpEmittedToolCallMeta(
  appMeta: AcpToolAppMetaTracker,
  update: SessionUpdate,
  dialect: AcpDialect,
  emitted: readonly ProviderTimelineEvent[]
): void {
  if (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') {
    return
  }
  const toolEvent = emitted.find(
    (
      e
    ): e is Extract<ProviderTimelineEvent, { type: 'item.open' | 'item.update' | 'item.close' }> =>
      (e.type === 'item.open' || e.type === 'item.update' || e.type === 'item.close') &&
      e.body.kind === 'tool-call' &&
      e.body.callId === update.toolCallId
  )
  if (toolEvent && toolEvent.body.kind === 'tool-call') {
    const normalized = dialect.normalizeToolUpdate?.(update) ?? update
    appMeta.observe(normalized, update, toolEvent.body.state, true, toolEvent.body.input)
  }
}

/** Builds ACP prompt blocks with pending MCP App model context for non-command prompts. */
export async function acpDispatchPromptWithMcpAppContext(
  sessionId: string,
  body: AgentJournalMessageItem,
  session: Parameters<typeof acpDispatchPrompt>[1],
  prependedContext?: AgentSessionPrependedContext
): Promise<{ prompt: ContentBlock[]; delivered?: () => void } | AgentJournalDispatchRejection> {
  const appContext = acpCommandName(body) !== null ? null : peekMcpAppModelContext(sessionId)
  const prompt = await acpDispatchPrompt(body, session, prependedContext, appContext?.text)
  return Array.isArray(prompt) ? { prompt, delivered: appContext?.delivered } : prompt
}

/** Closes an ACP session and drops its per-session relay MCP Apps state once no child owns it. */
export function closeAcpSessionWithMcpApps(
  children: {
    endings: { retire(id: string): void }
    sessions: ReadonlyMap<string, unknown>
    close(id: string): Promise<boolean>
  },
  relay: AcpMcpAppRelay | undefined,
  sessionId: string
): Promise<boolean> {
  children.endings.retire(sessionId)
  return children.close(sessionId).finally(() => {
    if (!children.sessions.has(sessionId)) {
      clearAcpMcpAppSession(relay, sessionId)
    }
  })
}
