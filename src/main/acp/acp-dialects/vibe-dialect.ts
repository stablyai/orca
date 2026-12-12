import { z } from 'zod'
import { usageLimitResetsAt } from '../../../shared/agent-session/failures/agent-session-usage-limit'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { SessionConfigSelectOption, ToolCallUpdate } from '../generated/acp-protocol.generated'
import type { AcpAgentError } from '../transport/acp-errors'
import { approvalNameFromToolCall, approvalRequestPresentation } from './acp-approval-presentation'
import type {
  AcpAdvertisedEfforts,
  AcpDialect,
  AcpRequestPresentation,
  AcpTurnEnding
} from './acp-dialect'

const APPROVAL_NAME = /^Requesting (?:approval|permission) to (.+)$/iu

// vibe-acp 3.1.x sends no content on the permission tool call, so fall back to its title or the
// tool name it puts in toolCallId; the action line is used when a build does send content.
const approvalRequest = (method: string, params: unknown): AcpRequestPresentation | undefined =>
  approvalRequestPresentation(
    method,
    params,
    (request) =>
      approvalNameFromToolCall(APPROVAL_NAME, request) ??
      request.toolCall.title ??
      request.toolCall.toolCallId
  )

// JSON-RPC's reserved cancel code marks a cancelled turn. The message text is not trusted: the
// agent child controls it, and a provider failure that merely mentions "cancel" stays an error.
const CANCELLED_ERROR_CODE = -32800
// vibe-acp shares -31001 between a provider rate limit and running out of Vibe allowance; only
// the allowance error carries `reason: "usage_limit"` and, when known, an ISO `resetAt`.
const RATE_LIMITED_ERROR_CODE = -31001

const usageLimitDataSchema = lazyZodSchema(() =>
  z.looseObject({ reason: z.literal('usage_limit'), resetAt: z.string().optional() })
)

function promptFailure(
  error: AcpAgentError,
  at: number
): Pick<AcpTurnEnding, 'stopReason' | 'usageLimit' | 'providerFailure'> | undefined {
  if (error.code === CANCELLED_ERROR_CODE) {
    return { stopReason: 'cancelled' }
  }
  if (error.code !== RATE_LIMITED_ERROR_CODE) {
    return undefined
  }
  const resetAt = usageLimitDataSchema.safeParse(error.data).data?.resetAt
  const resetsAt = resetAt === undefined ? undefined : usageLimitResetsAt(Date.parse(resetAt), at)
  return {
    stopReason: 'rate_limit',
    ...(resetsAt === undefined ? {} : { usageLimit: { resetsAt } })
  }
}

const fileWriteOutputSchema = lazyZodSchema(() =>
  z.looseObject({ file_existed: z.boolean(), previous_content: z.string().nullish() })
)

// vibe-acp sends `oldText: null` on every write_file diff, overwrites included. Its completed
// result says whether the file existed and, when readable as text, what it held. Only a write the
// result says created the file keeps the null; an overwrite diffs from the old text, and a write
// not yet reported (the pending call) or whose old text was unreadable diffs from empty, as before.
function normalizeToolUpdate(update: ToolCallUpdate): ToolCallUpdate {
  if (!update.content?.some((block) => block.type === 'diff' && block.oldText == null)) {
    return update
  }
  const written = fileWriteOutputSchema.safeParse(update.rawOutput).data
  if (written?.file_existed === false) {
    return update
  }
  const oldText = written?.previous_content ?? ''
  return {
    ...update,
    content: update.content.map((block) =>
      block.type === 'diff' && block.oldText == null ? { ...block, oldText } : block
    )
  }
}

const toolMetaSchema = lazyZodSchema(() => z.looseObject({ tool_name: z.string().min(1) }))

// vibe-acp lists user-invocable skills as commands with this fixed input hint.
const SKILL_INPUT_HINT = 'instructions for the skill'

const modelChoiceMetaSchema = lazyZodSchema(() =>
  z.looseObject({ thinking_levels: z.array(z.string()) })
)

// vibe-acp 3.2+ lists each model's thinking levels on its model choice; labels match its own menu.
function modelChoiceEfforts(choice: SessionConfigSelectOption): AcpAdvertisedEfforts | undefined {
  const meta = modelChoiceMetaSchema.safeParse(choice._meta)
  return meta.success
    ? {
        efforts: meta.data.thinking_levels.map((value) => ({
          value,
          label: value.charAt(0).toUpperCase() + value.slice(1)
        }))
      }
    : undefined
}

export const VIBE_ACP_DIALECT: AcpDialect = {
  clientCapabilities: { elicitation: { form: {} } },
  request: approvalRequest,
  promptFailure,
  normalizeToolUpdate,
  diffNullOldTextIsNewFile: true,
  toolName: (update) => toolMetaSchema.safeParse(update._meta).data?.tool_name,
  skillDescription: ({ description, input }) =>
    input?.hint === SKILL_INPUT_HINT ? description : null,
  // vibe-acp 3.1.x gives its thinking select the category `thinking`.
  effortConfigId: 'thinking',
  modelChoiceEfforts
}
