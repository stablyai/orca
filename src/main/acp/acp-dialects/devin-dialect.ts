import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { parseDevinEffortModelId } from '../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-devin'
import type { StructuredAgentListedSelection } from '../../native-chat/agent-session-wire/providers/structured-agent-definition'
import type { AcpDialect, AcpListedChatModel, AcpRequestPresentation } from './acp-dialect'
import {
  ACP_FORM_ELICITATION_METHOD,
  acpFormElicitationPresentation
} from '../requests/acp-form-elicitation'
import { isAcpUrlElicitation } from '../requests/acp-url-elicitation'
import { AcpRpcError, acpErrorDataWords } from '../transport/acp-errors'
import { devinRateLimitFailure } from './devin-rate-limit'

const CLOUD_SETUP_META_PREFIX = 'cognition.ai/cloudSetup'
const askUserQuestionSchema = lazyZodSchema(() =>
  z.looseObject({
    _meta: z.looseObject({ 'cognition.ai/allowOther': z.literal(true) })
  })
)

// Only ask_user_question gets a card: /cloud-setup forms may ask for secrets that the transcript keeps.
function askUserQuestionPresentation(params: unknown): AcpRequestPresentation {
  const parsed = askUserQuestionSchema.safeParse(params)
  if (
    !parsed.success ||
    Object.keys(parsed.data._meta).some((key) => key.startsWith(CLOUD_SETUP_META_PREFIX))
  ) {
    throw new AcpRpcError(-32602, 'Unsupported Devin elicitation form')
  }
  // ask_user_question promises the model an "Other" answer; Devin reads typed text as the value.
  return acpFormElicitationPresentation(params, { writeIns: true })
}

function normalizeDevinSlug(value: string): string {
  return value.replace(/\./g, '-')
}

function resolveDevinModelMatch(
  value: string,
  listed: readonly (string | { readonly id: string })[]
): { model: string; effort?: string } | null {
  const trimmed = value.trim()
  if (!trimmed || listed.length === 0) {
    return null
  }
  // Never strip speed/priority/context modifiers (`-lightning`, `-fast`, `-priority`, `-1m`):
  // ACP exposes speed and context separately, so dropping them would lose intent.
  const parsed = parseDevinEffortModelId(trimmed)
  if (parsed?.modifier) {
    return null
  }
  const effort = parsed?.effort
  const targetBase = normalizeDevinSlug(parsed ? parsed.base : trimmed)

  let matchedModel: string | null = null
  for (const item of listed) {
    const id = typeof item === 'string' ? item : item.id
    if (id === trimmed) {
      return null
    }
    const entryParsed = parseDevinEffortModelId(id)
    if (entryParsed?.modifier) {
      continue
    }
    // Effort-suffixed CLI variants only map to listed models that belong to a leveled family.
    if (effort !== undefined && !entryParsed) {
      continue
    }
    const entryBase = normalizeDevinSlug(entryParsed ? entryParsed.base : id)
    if (entryBase === targetBase) {
      if (matchedModel !== null) {
        // Ambiguous family base (e.g. fusion sidekicks with two listed levels); never guess.
        return null
      }
      matchedModel = id
    }
  }
  if (matchedModel === null) {
    return null
  }
  return effort ? { model: matchedModel, effort } : { model: matchedModel }
}

/** Resolves a Devin CLI variant (e.g. `swe-2-1-high`) or family slug (`swe-2.1`) to its ACP model + effort. */
export function resolveDevinUnlistedChatModel(
  value: string,
  listed: readonly (string | { readonly id: string })[]
): AcpListedChatModel | null {
  const match = resolveDevinModelMatch(value, listed)
  return match
    ? {
        model: match.model,
        ...(match.effort ? { effort: match.effort } : {}),
        fastMode: 'false',
        thinking: 'false'
      }
    : null
}

/** Maps a saved Devin CLI variant or family slug onto the ACP listed representative model for pickers. */
export const devinListedModelSelection: StructuredAgentListedSelection = (options, listed) => {
  const model = options.model
  if (!model || listed.length === 0) {
    return null
  }
  const match = resolveDevinModelMatch(model, listed)
  if (!match) {
    return null
  }
  return {
    ...options,
    model: match.model,
    ...(options.effort === undefined && match.effort !== undefined ? { effort: match.effort } : {})
  }
}

// Its mode commands would switch modes behind the permission picker; sign-in belongs to Orca's setup.
export const DEVIN_ACP_DIALECT: AcpDialect = {
  // Devin reports thought_level only for the running model; probe the others when picked.
  probesModelEfforts: 'on-demand',
  // Devin's ask_user_question rides standard ACP elicitation; without the form cap it asks in text.
  clientCapabilities: { elicitation: { form: {} } },
  unlistedChatModel: resolveDevinUnlistedChatModel,
  listedSelection: devinListedModelSelection,
  request: (method, params) =>
    method === ACP_FORM_ELICITATION_METHOD && !isAcpUrlElicitation(params)
      ? askUserQuestionPresentation(params)
      : undefined,
  // A spent model pool or usage quota fails the prompt with Devin's own refusal text.
  promptFailure: (error, at) =>
    devinRateLimitFailure([acpErrorDataWords(error.data), error.message].join('\n'), at),
  withheldCommands: ['ask', 'plan', 'code', 'smart', 'bypass', 'login', 'logout']
}
