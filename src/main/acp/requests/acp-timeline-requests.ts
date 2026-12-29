import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  formatToolInput,
  truncateToolDetail
} from '../../../shared/native-chat/tools/native-chat-tool-summary'
import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import { isPlainRecord } from '../../../shared/validation/plain-record'
import { fileChangeApprovalDetail } from '../../native-chat/agent-session-journal/item-lifecycle/journal-file-change-approval-detail'
import { boundJournalPromptText } from '../../native-chat/agent-session-journal/item-lifecycle/journal-prompt-body-bounds'
import { boundedPatch } from '../../native-chat/agent-session-timeline/provider-timeline-bounded-patch'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import {
  pendingAcpResolution,
  type AcpDialect,
  type AcpRequestPresentation
} from '../acp-dialects/acp-dialect'
import type { RequestPermissionRequest, ToolCallUpdate } from '../generated/acp-protocol.generated'
import type { AcpToolTimeline } from '../timeline/acp-tool-timeline'
import type { AcpSteerReadRequest } from '../turns/acp-steer-read-point'
import { AcpRpcError } from '../transport/acp-errors'
import { ACP_FORM_ELICITATION_METHOD, acpFormElicitationPresentation } from './acp-form-elicitation'
import { acpUrlElicitationPresentation, isAcpUrlElicitation } from './acp-url-elicitation'
import { readAcpPermissionRequest } from '../protocol/acp-permission-requests'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  isAgentJournalPromptIntent,
  type AgentJournalToolCallItem
} from '../../../shared/agent-session/journal/agent-session-journal-types'

/** `call` reads the running call the request names; it and `dialect` fill in a request with no title. */
export function acpPermissionPresentation(
  params: unknown,
  description?: string,
  call?: () => AgentJournalToolCallItem | undefined,
  dialect?: AcpDialect
): AcpRequestPresentation {
  // Runtime parsing already reported dropped fields.
  const request = readAcpPermissionRequest(params, () => {})
  if (!request) {
    throw new AcpRpcError(-32602, 'Invalid ACP permission request')
  }
  return acpPermissionPresentationFromRequest(request, description, call, dialect)
}

/** Same, for a caller that already parsed the request. */
export function acpPermissionPresentationFromRequest(
  request: RequestPermissionRequest,
  description?: string,
  call?: () => AgentJournalToolCallItem | undefined,
  dialect?: AcpDialect
): AcpRequestPresentation {
  const { options, toolCall: sent } = request
  const command = isPlainRecord(sent.rawInput) ? sent.rawInput.command : undefined
  // OpenCode's title is the command; its arguments say it too, and where it runs.
  const isTitle = typeof command === 'string' && command.trim() === sent.title?.trim()
  const toolCall = isTitle ? { ...sent, title: undefined, name: sent.name ?? 'shell' } : sent
  const plan = dialect?.planApproval?.(toolCall)
  const untitled = !plan && !toolCall.title
  const announced = untitled ? call?.() : undefined
  const toolName = untitled
    ? (dialect?.toolName?.(toolCall) ?? toolCall.name ?? announced?.name)
    : undefined
  const title = plan ? 'Review proposed plan' : toolName ? `Allow ${toolName}?` : toolCall.title
  const input = untitled ? (toolCall.rawInput ?? announced?.input) : plan?.text
  const about =
    description ?? (dialect?.permissionContentIsReason ? permissionReason(toolCall) : '')
  return {
    body: {
      kind: 'approval',
      title: title || 'Permission requested',
      ...(toolName ? { toolName } : {}),
      ...(about ? { description: about } : {}),
      ...(plan ? { subject: plan } : {}),
      detail: toolInputDetail(input) ?? proposedEdits(toolCall),
      options: options.map((option) => ({
        id: option.optionId,
        label: dialect?.permissionOptionLabel?.(option, toolCall) ?? option.name,
        ...(isAgentJournalPromptIntent(option.kind) ? { intent: option.kind } : {})
      })),
      resolution: pendingAcpResolution
    },
    reply: (response) => {
      if (response === null) {
        return { outcome: { outcome: 'cancelled' } }
      }
      if (
        response.kind !== 'option' ||
        !options.some((option) => option.optionId === response.optionId)
      ) {
        throw new AcpRpcError(-32602, 'Permission answer must select an offered option')
      }
      return { outcome: { outcome: 'selected', optionId: response.optionId } }
    }
  }
}

const requestSessionSchema = lazyZodSchema(() =>
  z.object({
    sessionId: z.string(),
    _meta: z.looseObject({ isReplay: z.boolean().optional() }).nullish().catch(undefined)
  })
)
const UNADVERTISED_CLIENT_METHOD = /^(?:fs|terminal)\//
const requestToolSchema = lazyZodSchema(() =>
  z.object({
    toolCallId: z.string().optional(),
    toolCall: z.object({ toolCallId: z.string() }).optional()
  })
)

/** What a card shows the steer read point: a question (carrying its tool call id for form
 *  elicitations), or a permission for a tool call. Null for another session's, a sessionless,
 *  or a child agent's card. */
export function acpSteerReadRequest(
  method: string,
  params: unknown,
  { presentation }: { presentation?: AcpRequestPresentation },
  options: { sessionId: string; dialect: AcpDialect }
): AcpSteerReadRequest | null {
  const session = requestSessionSchema.safeParse(params)
  if (!presentation || !session.success || session.data.sessionId !== options.sessionId) {
    return null
  }
  // A replayed card is history, as the notification path treats it.
  if (session.data._meta?.isReplay === true) {
    return null
  }
  const tool = requestToolSchema.safeParse(params)
  const callId = tool.success ? (tool.data.toolCall?.toolCallId ?? tool.data.toolCallId) : undefined
  if (callId && options.dialect.toolCallAgentId?.(options.sessionId, callId)) {
    return null
  }
  if (presentation.body.kind === 'question') {
    return method === ACP_FORM_ELICITATION_METHOD && callId
      ? { kind: 'question', toolCallId: callId }
      : { kind: 'question' }
  }
  return method === 'session/request_permission' && callId
    ? { kind: 'permission', toolCallId: callId }
    : null
}

const REASON_MAX_CHARS = 512

/** The request's text blocks, less any that repeat its title or arguments (a plan, the command). */
function permissionReason({ title, rawInput, content }: ToolCallUpdate): string {
  const shown = [title, ...(isPlainRecord(rawInput) ? Object.values(rawInput) : [rawInput])]
  const reason = (content ?? [])
    .map((block) =>
      block.type === 'content' && block.content.type === 'text' ? block.content.text.trim() : ''
    )
    .filter(
      (text) => text && !shown.some((said) => typeof said === 'string' && said.includes(text))
    )
    .join('\n')
  return reason.length > REASON_MAX_CHARS
    ? `${sliceAtCodeUnitLimit(reason, REASON_MAX_CHARS)}…`
    : reason
}

function toolInputDetail(input: unknown): string | null {
  if (isPlainRecord(input) && typeof input.command === 'string') {
    // Whole and first: only the other arguments are cut, and the detail stays readable JSON.
    const { command, ...others } = input
    const rest = truncateToolDetail(JSON.stringify(others))
    const shown = rest.endsWith('}') ? others : { otherArguments: rest }
    return formatToolInput({ command: boundJournalPromptText(command), ...shown })
  }
  const detail = truncateToolDetail(formatToolInput(input))
  return detail === '' || detail === '{}' || detail === '[]' ? null : detail
}

const EDIT_DETAIL_LIMITS = { inlineHeadBytes: 64 * 1024 }
// One request can name many files and is presented on the main process.
const REQUEST_DIFF_BUDGET_MS = 4

/** The request's diffs, which its title leaves out. OpenCode's title is the file's path. */
function proposedEdits({ title, content }: ToolCallUpdate): string | null {
  const deadline = performance.now() + REQUEST_DIFF_BUDGET_MS
  let diffLength = 0
  const edits = (content ?? []).flatMap((block) => {
    if (block.type !== 'diff') {
      return []
    }
    const label = block.path === title ? '' : block.path
    if (diffLength >= EDIT_DETAIL_LIMITS.inlineHeadBytes) {
      return [{ path: block.path, label, diff: '' }]
    }
    const patch = boundedPatch(block.path, block.oldText ?? null, block.newText, {
      fullDiffTextLimit: 0,
      timeoutMs: deadline - performance.now()
    })
    const hunks = patch.search(/^@@ /m)
    const diff = hunks === -1 ? '' : patch.slice(hunks).replace(/\n$/, '')
    diffLength += diff.length
    return [{ path: block.path, label, diff }]
  })
  return fileChangeApprovalDetail(edits, EDIT_DETAIL_LIMITS)
}

/** The running call a request names, with its whole input; undefined once it settled or its turn ended. */
function runningCall(
  tools: AcpToolTimeline,
  callId: string | undefined
): AgentJournalToolCallItem | undefined {
  if (!callId) {
    return undefined
  }
  const body = tools.callState(callId)?.body
  return body ? tools.wholeCall(callId, body) : undefined
}

export function translateAcpRequest(
  method: string,
  params: unknown,
  id: string | number,
  options: {
    sessionId: string
    dialect: AcpDialect
    tools: AcpToolTimeline
  }
): {
  events: ProviderTimelineEvent[]
  presentation?: AcpRequestPresentation
  settled?: { reply: unknown }
} {
  const session = requestSessionSchema.safeParse(params)
  const sessionless = options.dialect.sessionlessRequests?.includes(method) && !session.success
  if (!sessionless && (!session.success || session.data.sessionId !== options.sessionId)) {
    throw new AcpRpcError(-32602, 'ACP request belongs to an unknown session')
  }
  const tool = requestToolSchema.safeParse(params)
  const callId = tool.success ? (tool.data.toolCall?.toolCallId ?? tool.data.toolCallId) : undefined
  const childAgentId = callId
    ? options.dialect.toolCallAgentId?.(options.sessionId, callId)
    : undefined
  const producer = childAgentId
    ? { producer: { agentId: childAgentId, producerKind: 'agent' as const } }
    : {}
  const join = childAgentId
    ? {
        thread: options.sessionId,
        scope: AGENT_JOURNAL_THREAD_SCOPE,
        scopeItems: [`tool:${callId}`]
      }
    : { thread: options.sessionId, ...(callId ? options.tools.join(callId) : {}) }
  const settlement =
    method === 'session/request_permission'
      ? undefined
      : options.dialect.settleRequest?.(method, params)
  if (settlement) {
    const plan = settlement.plan
    return {
      settled: { reply: settlement.reply },
      events:
        plan === undefined
          ? []
          : [
              {
                type: 'item.update',
                // Request ids restart with each process; a tool call id names this plan alone.
                item: `${method}:${callId ?? JSON.stringify(id)}`,
                body: {
                  kind: 'status',
                  presentation: 'plan-document',
                  text: plan
                },
                join,
                ...producer
              }
            ]
    }
  }
  const presentation =
    options.dialect.request?.(method, params) ??
    (method === 'session/request_permission'
      ? acpPermissionPresentation(
          params,
          undefined,
          () => runningCall(options.tools, callId),
          options.dialect
        )
      : undefined) ??
    (method === ACP_FORM_ELICITATION_METHOD
      ? isAcpUrlElicitation(params)
        ? acpUrlElicitationPresentation(params)
        : acpFormElicitationPresentation(params)
      : undefined)
  if (!presentation) {
    // OpenCode 1.x repeats completed writes through unadvertised client methods; omit their rows.
    if (UNADVERTISED_CLIENT_METHOD.test(method)) {
      return { events: [] }
    }
    return {
      events: [
        {
          type: 'provider.frame',
          frameKind: `request:${method}`,
          payload: params,
          join,
          ...producer
        }
      ]
    }
  }
  return {
    presentation,
    events: [
      {
        type: 'request.open',
        request: `${method}:${JSON.stringify(id)}`,
        body: presentation.body,
        join,
        ...producer,
        // The live exchange ends only by answer or withdrawal, not with the turn that shows it.
        outlivesTurn: true
      }
    ]
  }
}
