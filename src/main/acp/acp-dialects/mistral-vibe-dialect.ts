import { z } from 'zod'
import { usageLimitResetsAt } from '#shared/agent-session/failures/agent-session-usage-limit'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { isPlainRecord } from '#shared/validation/plain-record'
import type {
  CompactionUpdate,
  SessionUpdate,
  ToolCallUpdate
} from '../generated/acp-protocol.generated'
import type { AcpAgentError } from '../transport/acp-errors'
import { acpSelectChoices } from '../options/acp-select-choices'
import type { AcpDialect, AcpTurnEnding } from './acp-dialect'

const INVALID_PARAMS = -32602
const RATE_LIMITED = -31001
const SESSION_OPEN_ELSEWHERE = -31011
const SESSION_ENDED = -31013
const NOTHING_TO_COMPACT = 'No conversation history to compact yet.'
const SKILL_INPUT_HINT = 'instructions for the skill'

const usageLimitSchema = lazyZodSchema(() =>
  z.looseObject({ reason: z.literal('usage_limit'), resetAt: z.string() })
)
const fileWriteSchema = lazyZodSchema(() =>
  z.looseObject({ fileExisted: z.boolean(), previousContent: z.string().nullish() })
)
const toolMetaSchema = lazyZodSchema(() => z.looseObject({ tool_name: z.string().min(1) }))
const modelChoiceMetaSchema = lazyZodSchema(() =>
  z.looseObject({ thinking_levels: z.array(z.string().min(1)) })
)

// Vibe's spent allowance shares the rate-limit code; only it can name a reset time.
function promptFailure(
  error: AcpAgentError,
  at: number
): Pick<AcpTurnEnding, 'stopReason' | 'usageLimit'> | undefined {
  if (error.code !== RATE_LIMITED) {
    return undefined
  }
  const limit = usageLimitSchema.safeParse(error.data).data
  const resetsAt = limit && usageLimitResetsAt(Date.parse(limit.resetAt), at)
  return {
    stopReason: 'rate_limit',
    ...(resetsAt === undefined ? {} : { usageLimit: { resetsAt } })
  }
}

const isShell = (update: ToolCallUpdate): boolean => update._meta?.effect_kind === 'shell'

// Vibe's own warnings and command replies have a bare UUID, the model's messages a prefixed one
// (3.2.2 and 3.2.9). A command's prompt has already opened its turn.
const BARE_UUID = /^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/

// Every write_file diff omits the old text; only the finished call says whether it replaced a file.
function normalizeToolUpdate(update: ToolCallUpdate): ToolCallUpdate {
  // 3.2.2 repeats the whole output here when stdout and stderr were interleaved.
  if (isShell(update) && update.status === 'completed' && update.rawOutput != null) {
    return { ...update, content: undefined }
  }
  if (!update.content?.some((block) => block.type === 'diff' && block.oldText == null)) {
    return update
  }
  const written = fileWriteSchema.safeParse(update.rawOutput).data
  if (written?.fileExisted === false) {
    return update
  }
  const oldText = written?.previousContent ?? ''
  return {
    ...update,
    content: update.content.map((block) =>
      block.type === 'diff' && block.oldText == null ? { ...block, oldText } : block
    )
  }
}

// `/compact` also reports through its own card, which only its titles identify.
const COMPACT_COMMAND_TITLES = new Set([
  'Compacting conversation history...',
  'Compacted conversation history',
  'Compaction failed'
])

function compactionUpdate(update: SessionUpdate): CompactionUpdate | undefined {
  if (
    (update.sessionUpdate !== 'tool_call' && update.sessionUpdate !== 'tool_call_update') ||
    (update._meta?.checkpoint_kind !== 'compaction' &&
      !COMPACT_COMMAND_TITLES.has(update.title ?? ''))
  ) {
    return undefined
  }
  // A failed automatic compaction also says `completed`; only its details carry the error.
  const details = update.rawOutput ?? update.rawInput
  const failed = update.status === 'failed' || (isPlainRecord(details) && details.error != null)
  return {
    compactionId: update.toolCallId,
    status: failed ? 'failed' : update.status === 'completed' ? 'completed' : 'in_progress'
  }
}

// Each model choice lists its own thinking levels, so none needs probing.
const choiceEfforts: NonNullable<AcpDialect['familyEfforts']> = (_models, modelOption) =>
  new Map(
    (modelOption ? acpSelectChoices(modelOption) : []).flatMap((choice) => {
      const meta = modelChoiceMetaSchema.safeParse(choice._meta).data
      const efforts = meta?.thinking_levels.map((value) => ({
        value,
        label: value.charAt(0).toUpperCase() + value.slice(1)
      }))
      return efforts ? [[choice.value, { efforts }] as const] : []
    })
  )

export const MISTRAL_VIBE_ACP_DIALECT: AcpDialect = {
  // Vibe offers the model its question tool only to clients that take forms.
  clientCapabilities: { elicitation: { form: {} } },
  promptFailure,
  normalizeToolUpdate,
  toolContentAppends: isShell,
  opensNoTurn: (update) =>
    update.sessionUpdate === 'agent_message_chunk' && BARE_UUID.test(update.messageId ?? ''),
  // Goals and scheduled prompts run with no prompt open.
  reactiveWakeups: true,
  diffNullOldTextIsNewFile: true,
  familyEfforts: choiceEfforts,
  toolName: (update) =>
    toolMetaSchema.safeParse(update._meta).data?.tool_name.replace(/^vibe\./, ''),
  skillDescription: ({ description, input }) =>
    input?.hint === SKILL_INPUT_HINT ? description : null,
  compactionUpdate,
  compactionReply: (reply) =>
    reply.trim() === NOTHING_TO_COMPACT
      ? { outcome: 'skipped', detail: NOTHING_TO_COMPACT }
      : undefined,
  sessionLost: (error) => error.code === SESSION_ENDED,
  // A terminal holds the conversation; a replacement would drop it.
  reopenRefusedKeepSession: (error) => error.code === SESSION_OPEN_ELSEWHERE,
  reopenFoundNoSession: (error) =>
    error.code === INVALID_PARAMS && error.message.startsWith('Session not found: ')
}
