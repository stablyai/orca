import type {
  AgentJournalApprovalItem,
  AgentJournalProducerLinkage,
  AgentJournalPromptIntent,
  AgentJournalPromptOption,
  AgentJournalQuestion,
  AgentJournalQuestionItem,
  AgentJournalResolution
} from '#shared/agent-session/journal/agent-session-journal-types'
import {
  agentSessionProviderQuestionAnswers,
  type AgentSessionPromptResponse
} from '#shared/agent-session/requests/prompts/agent-session-question-answer'
import type { ProviderTimelineRequestBody } from '../../../native-chat/agent-session-timeline/provider-timeline-event'
import {
  asJsonRecord as asRecord,
  readNonEmptyString as readString
} from '../../app-server/zcode-json-record'

const TOOL_INPUT_HEAD_BYTES = 4 * 1024

export type ZcodeSubagentOrigin = {
  childSessionId: string
  agentId?: string
  agentType?: string
  description?: string
  parentToolCallId?: string
  parentSessionId?: string
}

export type ZcodeInteractionPresentation = {
  body: ProviderTimelineRequestBody
  reply: (response: AgentSessionPromptResponse | null) => unknown
  requestId: string | null
  origin?: ZcodeSubagentOrigin
  producer?: AgentJournalProducerLinkage
}

function pendingResolution(): AgentJournalResolution {
  return {
    state: 'pending',
    selectedOptionId: null,
    resolvedBy: null,
    resolvedAt: null
  }
}

function toolInputDetail(input: unknown): string | null {
  if (input === undefined || input === null) {
    return null
  }
  try {
    const serialized = typeof input === 'string' ? input : JSON.stringify(input, null, 2)
    if (!serialized) {
      return null
    }
    const bytes = Buffer.byteLength(serialized, 'utf8')
    if (bytes <= TOOL_INPUT_HEAD_BYTES) {
      return serialized
    }
    return `${Buffer.from(serialized, 'utf8').subarray(0, TOOL_INPUT_HEAD_BYTES).toString('utf8')}…`
  } catch {
    return null
  }
}

function parseSubagentOrigin(
  rawOrigin: unknown,
  rootSessionId: string
): { origin?: ZcodeSubagentOrigin; producer?: AgentJournalProducerLinkage } {
  const origin = asRecord(rawOrigin)
  if (!origin || origin.kind !== 'subagent') {
    return {}
  }
  const childSessionId = readString(origin.childSessionId)
  if (!childSessionId) {
    return {}
  }
  const parentSessionId = readString(origin.parentSessionId)
  const parentToolCallId = readString(origin.parentToolCallId)
  const parsed: ZcodeSubagentOrigin = {
    childSessionId,
    ...(readString(origin.agentId) ? { agentId: readString(origin.agentId) } : {}),
    ...(readString(origin.agentType) ? { agentType: readString(origin.agentType) } : {}),
    ...(readString(origin.description) ? { description: readString(origin.description) } : {}),
    ...(parentToolCallId ? { parentToolCallId } : {}),
    ...(parentSessionId ? { parentSessionId } : {})
  }
  const producer: AgentJournalProducerLinkage = {
    agentId: childSessionId,
    ...(parentSessionId && parentSessionId !== rootSessionId
      ? { parentAgentId: parentSessionId }
      : {}),
    ...(parentToolCallId ? { providerParentRef: parentToolCallId } : {}),
    producerKind: 'agent'
  }
  return { origin: parsed, producer }
}

function mapPermissionIntent(kind: string | undefined): AgentJournalPromptIntent | undefined {
  switch (kind ?? '') {
    case 'allow_once':
      return 'allow_once'
    case 'allow_always':
    case 'allow_project':
    case 'allow_session':
      return 'allow_always'
    case 'deny':
    case 'reject_once':
      return 'reject_once'
    case 'reject_always':
      return 'reject_always'
    default:
      return undefined
  }
}

function permissionPresentation(
  record: Record<string, unknown>,
  requestId: string | null,
  originMeta: ReturnType<typeof parseSubagentOrigin>
): ZcodeInteractionPresentation {
  const toolName = readString(record.toolName) ?? 'tool'
  const rawOptions = Array.isArray(record.options) ? record.options : []
  const optionEntries: {
    id: string
    kind?: string
    response?: Record<string, unknown>
    journal: AgentJournalPromptOption
  }[] = []

  for (const entry of rawOptions) {
    const opt = asRecord(entry)
    const optionId = readString(opt?.optionId)
    const label = readString(opt?.name) ?? optionId
    if (!optionId || !label) {
      continue
    }
    const kind = readString(opt?.kind)
    const intent = mapPermissionIntent(kind)
    const description = readString(opt?.description)
    const response = asRecord(opt?.response) ?? undefined
    optionEntries.push({
      id: optionId,
      kind,
      response,
      journal: {
        id: optionId,
        label,
        ...(description ? { description } : {}),
        ...(intent ? { intent } : {}),
        ...(kind === 'allow_session' ? { sessionOnly: true as const } : {})
      }
    })
  }

  if (optionEntries.length === 0) {
    optionEntries.push(
      {
        id: 'allow_once',
        kind: 'allow_once',
        response: { decision: 'allow' },
        journal: { id: 'allow_once', label: 'Allow once', intent: 'allow_once' }
      },
      {
        id: 'deny',
        kind: 'deny',
        response: { decision: 'deny' },
        journal: { id: 'deny', label: 'Deny', intent: 'reject_once' }
      }
    )
  }

  const reason = readString(record.reason)
  const body: AgentJournalApprovalItem = {
    kind: 'approval',
    title: `Allow ${toolName}?`,
    displayName: toolName,
    toolName,
    ...(reason ? { description: reason } : {}),
    declineFeedback: true,
    detail: toolInputDetail(record.input),
    options: optionEntries.map((entry) => entry.journal),
    resolution: pendingResolution()
  }

  return {
    body,
    requestId,
    ...originMeta,
    reply: (response) => {
      if (!response || response.kind !== 'option') {
        return { decision: 'deny', reason: 'Cancelled by user' }
      }
      const selected = optionEntries.find((entry) => entry.id === response.optionId)
      const feedback = readString(response.feedback)
      // Preserve the full `option.response` (including `permissionUpdates` for allow_always rules).
      if (selected?.response) {
        const decision = readString(selected.response.decision) ?? 'deny'
        if (decision === 'deny') {
          return {
            ...selected.response,
            decision: 'deny',
            reason: feedback ?? readString(selected.response.reason) ?? 'Denied by user'
          }
        }
        return { ...selected.response }
      }
      const allow = selected?.kind?.startsWith('allow') === true
      return allow
        ? { decision: 'allow' }
        : { decision: 'deny', reason: feedback ?? 'Denied by user' }
    }
  }
}

function planApprovalPresentation(
  record: Record<string, unknown>,
  requestId: string | null,
  originMeta: ReturnType<typeof parseSubagentOrigin>
): ZcodeInteractionPresentation {
  const input = asRecord(record.input)
  const plan = readString(input?.plan) ?? readString(record.prompt) ?? ''
  const filePath = readString(input?.planFilePath) ?? readString(input?.filePath)
  const body: AgentJournalApprovalItem = {
    kind: 'approval',
    title: 'Exit plan mode',
    toolName: 'ExitPlanMode',
    subject: { kind: 'plan', text: plan, ...(filePath ? { filePath } : {}) },
    declineFeedback: true,
    detail: null,
    options: [
      { id: 'approve', label: 'Approve plan', intent: 'allow_once' },
      { id: 'reject', label: 'Keep planning', intent: 'reject_once' }
    ],
    resolution: pendingResolution()
  }

  return {
    body,
    requestId,
    ...originMeta,
    reply: (response) => {
      if (!response || response.kind !== 'option') {
        return { action: 'cancel', reason: 'Plan review cancelled' }
      }
      if (response.optionId === 'approve') {
        return { action: 'accept', content: { answer_0: 'approve' } }
      }
      const feedback = readString(response.feedback)
      // ZCode routes non-"approve" accept answers as `plan_approval_feedback` so the model revises the plan.
      if (feedback) {
        // Avoid colliding with ZCode's literal "approve" sentinel when the user chose "Keep planning".
        const safeFeedback = /^approve$/iu.test(feedback) ? `Keep planning: ${feedback}` : feedback
        return { action: 'accept', content: { answer_0: safeFeedback } }
      }
      return { action: 'decline', reason: 'Plan rejected' }
    }
  }
}

function buildQuestionItems(
  record: Record<string, unknown>,
  isMcpElicitation: boolean
): {
  questions: AgentJournalQuestion[]
  rawTexts: string[]
  optionPreviewByKey: Map<string, string>
} {
  const rawQuestions = Array.isArray(record.questions) ? record.questions : []
  const questions: AgentJournalQuestion[] = []
  const rawTexts: string[] = []
  const optionPreviewByKey = new Map<string, string>()

  for (const entry of rawQuestions) {
    const q = asRecord(entry)
    const text = readString(q?.question)
    if (!text) {
      continue
    }
    const index = questions.length
    const id = `q_${index}`
    const header = readString(q?.header)
    const multiSelect = q?.multiSelect === true
    const rawOptions = Array.isArray(q?.options) ? q.options : []
    const options: AgentJournalPromptOption[] = []
    for (const optEntry of rawOptions) {
      const opt = asRecord(optEntry)
      const value = readString(opt?.value) ?? readString(opt?.label)
      const label = readString(opt?.label) ?? value
      if (!value || !label) {
        continue
      }
      const description = readString(opt?.description)
      const preview =
        typeof opt?.preview === 'string' && opt.preview.length > 0 ? opt.preview : undefined
      if (preview) {
        optionPreviewByKey.set(`${id}:${value}`, preview)
      }
      options.push({
        id: value,
        label,
        ...(description ? { description } : {}),
        ...(preview ? { preview } : {})
      })
    }
    rawTexts.push(text)
    questions.push({
      id,
      question: text,
      ...(header ? { header } : {}),
      multiSelect,
      options,
      freeTextQuestionId: id,
      freeTextInput: { allowEmpty: isMcpElicitation },
      ...(!isMcpElicitation ? { skippable: true as const } : {})
    })
  }

  if (questions.length === 0) {
    const fallbackPrompt =
      readString(record.prompt) ??
      readString(asRecord(record.input)?.message) ??
      'Input requested by ZCode'
    rawTexts.push(fallbackPrompt)
    questions.push({
      id: 'q_0',
      question: fallbackPrompt,
      multiSelect: false,
      options: [],
      freeTextQuestionId: 'q_0',
      freeTextInput: { allowEmpty: isMcpElicitation }
    })
  }

  return { questions, rawTexts, optionPreviewByKey }
}

function userInputPresentation(
  record: Record<string, unknown>,
  requestId: string | null,
  originMeta: ReturnType<typeof parseSubagentOrigin>,
  isMcpElicitation: boolean
): ZcodeInteractionPresentation {
  const schema = asRecord(record.schema)
  const serverName =
    readString(schema?.serverName) ?? readString(asRecord(record.input)?.serverName)
  const { questions, rawTexts, optionPreviewByKey } = buildQuestionItems(record, isMcpElicitation)

  const headline =
    isMcpElicitation && serverName
      ? `[${serverName}] ${questions.map((q) => q.question).join(' ')}`
      : questions.map((q) => q.question).join(' ')

  const body: AgentJournalQuestionItem = {
    kind: 'question',
    question: headline,
    options: questions.length === 1 ? questions[0]!.options : [],
    questions,
    ...(questions.length === 1
      ? {
          freeTextQuestionId: questions[0]!.freeTextQuestionId,
          freeTextInput: questions[0]!.freeTextInput
        }
      : {}),
    resolution: pendingResolution()
  }

  return {
    body,
    requestId,
    ...originMeta,
    reply: (response) => {
      if (!response || response.kind !== 'answers') {
        return { action: 'decline', reason: 'Cancelled by user' }
      }
      const providerAnswers = agentSessionProviderQuestionAnswers(questions, response.answers)
      const answersByQuestion: Record<string, string> = {}
      const indexedContent: Record<string, unknown> = {}
      const annotations: Record<string, { preview?: string; notes?: string }> = {}

      for (const answer of providerAnswers) {
        const qIndex = questions.findIndex((entry) => entry.id === answer.questionId)
        if (qIndex === -1) {
          continue
        }
        const question = questions[qIndex]!
        const questionText = rawTexts[qIndex]!
        const labels = answer.optionIds.flatMap((optionId) => {
          const opt = question.options.find((entry) => entry.id === optionId)
          return opt ? [opt.label] : []
        })
        const other = answer.other?.trim()
        const parts = [...labels, ...(other ? [other] : [])].filter(Boolean)
        if (parts.length > 0) {
          const joined = parts.join(', ')
          answersByQuestion[questionText] = joined
          indexedContent[`answer_${qIndex}`] = joined
        }
        const selectedPreview =
          answer.optionIds.length === 1
            ? optionPreviewByKey.get(`${question.id}:${answer.optionIds[0]}`)
            : undefined
        if (selectedPreview || (other && labels.length > 0)) {
          annotations[questionText] = {
            ...(selectedPreview ? { preview: selectedPreview } : {}),
            ...(other && labels.length > 0 ? { notes: other } : {})
          }
        }
      }

      // AskUserQuestion treats `{ action: "accept", content: { answers: {} } }` as explicit skip/continue.
      return {
        action: 'accept',
        content: {
          ...indexedContent,
          answers: answersByQuestion,
          ...(Object.keys(annotations).length > 0 ? { annotations } : {})
        }
      }
    }
  }
}

export function zcodeInteractionPresentation(
  method: string,
  params: unknown,
  rootSessionId: string
): ZcodeInteractionPresentation | null {
  const record = asRecord(params)
  if (!record) {
    return null
  }
  const requestId = readString(record.requestId) ?? null
  const originMeta = parseSubagentOrigin(record.origin, rootSessionId)

  if (method === 'interaction/requestPermission') {
    return permissionPresentation(record, requestId, originMeta)
  }
  if (method === 'interaction/requestUserInput') {
    const schema = asRecord(record.schema)
    const interaction = readString(schema?.interaction)
    if (interaction === 'plan_approval') {
      return planApprovalPresentation(record, requestId, originMeta)
    }
    return userInputPresentation(record, requestId, originMeta, interaction === 'mcp_elicitation')
  }
  return null
}
