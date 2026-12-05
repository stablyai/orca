import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { SessionConfigSelectOption } from '../generated/acp-protocol.generated'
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

function promptFailure(
  error: AcpAgentError,
  _at: number
): Pick<AcpTurnEnding, 'stopReason' | 'usageLimit' | 'providerFailure'> | undefined {
  if (error.code === CANCELLED_ERROR_CODE) {
    return { stopReason: 'cancelled' }
  }
  return undefined
}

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
  // vibe-acp 3.1.x gives its thinking select the category `thinking`.
  effortConfigId: 'thinking',
  modelChoiceEfforts
}
