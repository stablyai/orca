import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  isValidAgentSessionQuestionAnswers,
  legacyAgentSessionQuestionAnswers
} from '../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import type { ToolCallContent, ToolCallUpdate } from '../generated/acp-protocol.generated'
import { readAcpPermissionRequest } from '../protocol/acp-permission-requests'
import { AcpRpcError } from '../transport/acp-errors'
import { MAX_JOURNAL_GROUPED_PROMPT_QUESTIONS } from '../../native-chat/agent-session-journal/item-lifecycle/journal-prompt-body-bounds'
import type { StructuredAgentListedSelection } from '../../native-chat/agent-session-wire/providers/structured-agent-definition'
import {
  pendingAcpResolution,
  type AcpDialect,
  type AcpRequestPresentation,
  type AcpRequestSettlement
} from './acp-dialect'
import type { AcpListedChatModel } from './acp-listed-chat-model'
import { acpReplyNoticeFailure } from './acp-reply-notice-failure'
import {
  CURSOR_CHAT_EFFORT_IDS,
  CURSOR_CLI_MODEL_SUFFIX
} from '../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-gemini-cursor'

const ASK_QUESTION = 'cursor/ask_question'
const CREATE_PLAN = 'cursor/create_plan'
// Reports Cursor sends as requests; it ignores the reply, and plan updates already carry the todos.
const REPORTS = ['cursor/update_todos', 'cursor/task', 'cursor/generate_image']
// Cursor lists skills among its commands, tagging each skill's description with its scope.
const SKILL_SCOPE_TAG = /\s*\((?:project |user |builtin )?skill\)$/
// A refused question comes back as a permission request whose answers are all allow_once.
const QUESTION_FALLBACK_SKIP = '__ask_question_skip__'
// cursor-agent's exact chunk for a billing refusal; "Upgrade" also means plan-gated models, so not a usage limit.
const BILLING_NOTICE = /^\n\n(?:Upgrade your plan|Add a payment method) to continue$/
// cursor-agent's exact chunk when a prompt dies on any retriable error (dropped or stalled connection).
const TRANSPORT_NOTICE = /^\n\nError: RetriableError: [^\n]+$/

const questionRequestSchema = lazyZodSchema(() =>
  z.object({
    title: z.string().nullish(),
    questions: z
      .array(
        z.object({
          id: z.string(),
          prompt: z.string(),
          allowMultiple: z.boolean().nullish(),
          options: z.array(z.object({ id: z.string(), label: z.string() })).min(1)
        })
      )
      .min(1)
  })
)
const backgroundTaskOutputSchema = lazyZodSchema(() => z.object({ isBackground: z.literal(true) }))
const planRequestSchema = lazyZodSchema(() =>
  z.object({ plan: z.string().nullish(), overview: z.string().nullish() })
)

function questionRequest(params: unknown): AcpRequestPresentation {
  const parsed = questionRequestSchema.safeParse(params)
  if (!parsed.success) {
    throw new AcpRpcError(-32602, 'Invalid agent question request')
  }
  const questions = parsed.data.questions.map((question) => ({
    id: question.id,
    question: question.prompt,
    multiSelect: question.allowMultiple ?? false,
    options: question.options
  }))
  const body = {
    kind: 'question' as const,
    question: questions[0]!.question,
    options: questions[0]!.options,
    questions,
    resolution: pendingAcpResolution
  }
  return {
    body,
    reply: (response) => {
      if (response === null) {
        return { outcome: { outcome: 'cancelled' } }
      }
      const answers =
        response.kind === 'answers'
          ? response.answers
          : legacyAgentSessionQuestionAnswers(body, response.optionId)
      if (!answers || !isValidAgentSessionQuestionAnswers(questions, answers)) {
        throw new AcpRpcError(-32602, 'Question answer must answer every offered question')
      }
      return {
        outcome: {
          outcome: 'answered',
          answers: answers.map((answer) => ({
            questionId: answer.questionId,
            selectedOptionIds: answer.optionIds
          }))
        }
      }
    }
  }
}

// Shown as a question, so Full access never picks the first answer for the person.
function fallbackQuestionRequest(params: unknown): AcpRequestPresentation | undefined {
  const request = readAcpPermissionRequest(params, () => {})
  if (!request?.options.some((option) => option.optionId === QUESTION_FALLBACK_SKIP)) {
    return undefined
  }
  // The title is the group's; the question itself is the text content.
  const text = request.toolCall.content?.find(
    (block) => block.type === 'content' && block.content.type === 'text'
  )
  const question =
    (text?.type === 'content' && text.content.type === 'text' ? text.content.text : null) ??
    request.toolCall.title ??
    'The agent has a question'
  const options = request.options.map((option) => ({ id: option.optionId, label: option.name }))
  return {
    body: { kind: 'question', question, options, resolution: pendingAcpResolution },
    reply: (response) => {
      if (response === null) {
        return { outcome: { outcome: 'cancelled' } }
      }
      const optionId =
        response.kind === 'option' ? response.optionId : response.answers[0]?.optionIds[0]
      if (!options.some((option) => option.id === optionId)) {
        throw new AcpRpcError(-32602, 'Question answer must select an offered option')
      }
      return { outcome: { outcome: 'selected', optionId } }
    }
  }
}

const TOO_MANY_QUESTIONS = `Orca shows at most ${MAX_JOURNAL_GROUPED_PROMPT_QUESTIONS} questions at once; ask again with at most ${MAX_JOURNAL_GROUPED_PROMPT_QUESTIONS}.`

function settleRequest(method: string, params: unknown): AcpRequestSettlement | undefined {
  if (REPORTS.includes(method)) {
    return { reply: {} }
  }
  // A card keeps only so many questions; any error would make Cursor drop multi-select ones.
  if (
    method === ASK_QUESTION &&
    (questionRequestSchema.safeParse(params).data?.questions.length ?? 0) >
      MAX_JOURNAL_GROUPED_PROMPT_QUESTIONS
  ) {
    return { reply: { outcome: { outcome: 'skipped', reason: TOO_MANY_QUESTIONS } } }
  }
  if (method !== CREATE_PLAN) {
    return undefined
  }
  const parsed = planRequestSchema.safeParse(params)
  if (!parsed.success) {
    throw new AcpRpcError(-32602, 'Invalid agent plan request')
  }
  // Accepting saves Cursor's plan file and ends the turn; building waits for the next message.
  return {
    reply: { outcome: { outcome: 'accepted' } },
    plan:
      parsed.data.plan?.trim() ||
      parsed.data.overview?.trim() ||
      'The agent finished planning without writing a plan.'
  }
}

// Older Claude ids lead with the version: claude-4.6-opus-high-thinking-fast.
const LEGACY_CLAUDE_ID = /^claude-(\d+(?:\.\d+)?)-([a-z]+)(-[a-z-]+?)??(-thinking)?(-fast)?$/

function cliModelChoices(value: string, listed: readonly string[]): AcpListedChatModel | null {
  const id = value.replace(/^cursor-/, '')
  let named: AcpListedChatModel | null = null
  let matchedLength = 0
  // The longest listed id wins, so a model whose own id ends in an effort or Fast word keeps it.
  for (const model of listed) {
    const suffix =
      model.length > matchedLength && id.startsWith(model)
        ? CURSOR_CLI_MODEL_SUFFIX.exec(id.slice(model.length))
        : null
    if (suffix) {
      const [, thinking, effort, fast] = suffix
      matchedLength = model.length
      named = {
        model,
        ...(effort ? { effort } : {}),
        fastMode: fast ? 'true' : 'false',
        thinking: thinking ? 'true' : 'false'
      }
    }
  }
  return named
}

function unlistedChatModel(
  value: string,
  models: readonly { id: string }[]
): AcpListedChatModel | null {
  const listed = models.map((model) => model.id)
  const [, version, name, effort = '', thinking = '', fast = ''] =
    LEGACY_CLAUDE_ID.exec(value) ?? []
  return (
    cliModelChoices(value, listed) ??
    (version && name
      ? cliModelChoices(
          `claude-${name}-${version.replace('.', '-')}${thinking}${effort}${fast}`,
          listed
        )
      : null)
  )
}

// The CLI's `--model auto` is the chat server's `default`.
const CURSOR_CHAT_MODEL_IDS: ReadonlyMap<string, string> = new Map([['auto', 'default']])

function offeredListedEffort(
  effort: string | undefined,
  model: { readonly efforts: readonly { readonly value: string }[] }
): string | undefined {
  const alias = effort ? CURSOR_CHAT_EFFORT_IDS.get(effort) : undefined
  return alias &&
    !model.efforts.some(({ value }) => value === effort) &&
    model.efforts.some(({ value }) => value === alias)
    ? alias
    : effort
}

const listedSelection: StructuredAgentListedSelection = (saved, listed) => {
  if (!saved.model || listed.length === 0) {
    return null
  }
  const exact = listed.find(({ id }) => id === saved.model)
  if (exact) {
    const effort = offeredListedEffort(saved.effort, exact)
    return effort !== saved.effort && effort !== undefined ? { ...saved, effort } : null
  }
  const aliasedId = CURSOR_CHAT_MODEL_IDS.get(saved.model)
  const aliased = aliasedId ? listed.find(({ id }) => id === aliasedId) : undefined
  if (aliased) {
    const effort = offeredListedEffort(saved.effort, aliased)
    return { ...saved, model: aliased.id, ...(effort !== undefined ? { effort } : {}) }
  }
  const named = unlistedChatModel(saved.model, listed)
  const row = named ? listed.find(({ id }) => id === named.model) : undefined
  // A row cannot say thinking, and Cursor reopens a model with the parameters it last ran.
  if (!named || !row || named.thinking === 'true' || row.id.startsWith('claude-')) {
    return null
  }
  const effort = offeredListedEffort(saved.effort ?? named.effort, row)
  const fastMode = saved.fastMode ?? (row.supportsFastMode === false ? undefined : named.fastMode)
  return {
    ...saved,
    model: row.id,
    ...(effort !== undefined ? { effort } : {}),
    ...(fastMode !== undefined ? { fastMode } : {})
  }
}

const NEW_FILE_OLD_TEXT = '-- /dev/null'
const NEW_FILE_HEADER = /^\+\+ b\/[^\n]*\n?/u

// New files arrive as `-- /dev/null` and a `++ b/<path>` line ahead of the content; only that
// marker means added. Any other diff with no old text (a no-op edit sends none) stays an edit.
function normalizeDiffBlock(block: ToolCallContent): ToolCallContent {
  if (block.type !== 'diff') {
    return block
  }
  if (block.oldText === NEW_FILE_OLD_TEXT) {
    return { ...block, oldText: null, newText: block.newText.replace(NEW_FILE_HEADER, '') }
  }
  return block.oldText == null ? { ...block, oldText: '' } : block
}

function normalizeToolUpdate(update: ToolCallUpdate): ToolCallUpdate {
  return update.content?.some((block) => block.type === 'diff')
    ? { ...update, content: update.content.map(normalizeDiffBlock) }
    : update
}

export const CURSOR_ACP_DIALECT: AcpDialect = {
  // Model, effort and fast arrive as separate options instead of one selector per variant.
  clientCapabilities: { _meta: { parameterizedModelPicker: true } },
  fastConfigId: 'fast',
  thinkingConfigId: 'thinking',
  chatModelIds: CURSOR_CHAT_MODEL_IDS,
  unlistedChatModel,
  listedSelection,
  chatEffortIds: CURSOR_CHAT_EFFORT_IDS,
  sessionlessRequests: [ASK_QUESTION, CREATE_PLAN, ...REPORTS],
  request: (method, params) =>
    method === ASK_QUESTION
      ? questionRequest(params)
      : method === 'session/request_permission'
        ? fallbackQuestionRequest(params)
        : undefined,
  settleRequest,
  detachedReplies: Object.fromEntries(REPORTS.map((method) => [method, {}])),
  normalizeToolUpdate,
  diffNullOldTextIsNewFile: true,
  // Without a `subagents` capability, Cursor ends the prompt while background Tasks run and never reports their end.
  toolIdleWork: (update) =>
    update.status === 'completed' && backgroundTaskOutputSchema.safeParse(update.rawOutput).success
      ? { endsUnreported: true }
      : undefined,
  notification: (method, params) =>
    acpReplyNoticeFailure(method, params, BILLING_NOTICE) ??
    acpReplyNoticeFailure(
      method,
      params,
      TRANSPORT_NOTICE,
      {},
      // The frame keeps the notice as an automation run's provider detail.
      (text) => ({ failureDetail: text, failureFrame: text }),
      { provisional: true }
    ),
  skillDescription: ({ description }) => {
    const untagged = description.replace(SKILL_SCOPE_TAG, '')
    return untagged === description ? null : untagged
  }
}
