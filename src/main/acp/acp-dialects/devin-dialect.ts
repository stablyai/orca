import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { AcpDialect, AcpRequestPresentation } from './acp-dialect'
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

// Only `read` was captured on the wire; other calls keep their titles, which the command wording relies on.
const readToolMetaSchema = lazyZodSchema(() =>
  z.looseObject({
    _meta: z.looseObject({ 'cognition.ai/inferenceToolName': z.literal('read') })
  })
)

const stopHookSendBackSchema = lazyZodSchema(() =>
  z.looseObject({
    status: z.literal('completed'),
    _meta: z.looseObject({
      'cognition.ai/eventType': z.literal('hook_execution'),
      'cognition.ai/phase': z.literal('stop'),
      'cognition.ai/decision': z.literal('block')
    })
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

// Its mode commands would switch modes behind the permission picker; sign-in belongs to Orca's setup.
export const DEVIN_ACP_DIALECT: AcpDialect = {
  // Devin reports thought_level only for the running model; probe the others when picked.
  probesModelEfforts: 'on-demand',
  // Devin's ask_user_question rides standard ACP elicitation; without the form cap it asks in text.
  clientCapabilities: { elicitation: { form: {} } },
  // Devin titles a read `Read file`; its metadata names the tool.
  toolName: (update) =>
    readToolMetaSchema.safeParse(update).data?._meta['cognition.ai/inferenceToolName'],
  stopHookSendBack: (update) => stopHookSendBackSchema.safeParse(update).success,
  request: (method, params) =>
    method === ACP_FORM_ELICITATION_METHOD && !isAcpUrlElicitation(params)
      ? askUserQuestionPresentation(params)
      : undefined,
  // A spent model pool or usage quota fails the prompt with Devin's own refusal text.
  promptFailure: (error, at) =>
    devinRateLimitFailure([acpErrorDataWords(error.data), error.message].join('\n'), at),
  withheldCommands: ['ask', 'plan', 'code', 'smart', 'bypass', 'login', 'logout']
}
