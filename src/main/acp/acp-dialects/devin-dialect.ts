import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { AcpDialect, AcpListedModelChoice, AcpRequestPresentation } from './acp-dialect'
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

const DEVIN_LABEL_EFFORT =
  /\s+(?:low|medium|high|xhigh|max|none|minimal|no thinking)(?:\s+thinking)?(?=\s+(?:priority|fast|ultrafast|\d+m\b)|$)/iu

function withoutLabelEffort(label: string): string {
  return label
    .replace(DEVIN_LABEL_EFFORT, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

/** Devin rows are representative variants; their effort belongs only in the effort control. */
export function devinListedModelLabel(model: AcpListedModelChoice): string {
  if (model.id.startsWith('fusion-')) {
    const sidekick = model.label.indexOf(' + ')
    const lead = withoutLabelEffort(sidekick === -1 ? model.label : model.label.slice(0, sidekick))
    const label = sidekick === -1 ? lead : `${lead}${model.label.slice(sidekick)}`
    return label || model.label
  }
  return withoutLabelEffort(model.label) || model.label
}

// Its mode commands would switch modes behind the permission picker; sign-in belongs to Orca's setup.
export const DEVIN_ACP_DIALECT: AcpDialect = {
  // Devin reports thought_level only for the running model; probe the others when picked.
  probesModelEfforts: 'on-demand',
  listedModelLabel: devinListedModelLabel,
  // Devin's ask_user_question rides standard ACP elicitation; without the form cap it asks in text.
  clientCapabilities: { elicitation: { form: {} } },
  request: (method, params) =>
    method === ACP_FORM_ELICITATION_METHOD && !isAcpUrlElicitation(params)
      ? askUserQuestionPresentation(params)
      : undefined,
  // A spent model pool or usage quota fails the prompt with Devin's own refusal text.
  promptFailure: (error, at) =>
    devinRateLimitFailure([acpErrorDataWords(error.data), error.message].join('\n'), at),
  withheldCommands: ['ask', 'plan', 'code', 'smart', 'bypass', 'login', 'logout']
}
