import {
  boundPayload,
  PROVIDER_FRAME_PAYLOAD_LIMITS
} from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import { claudeRecord } from './claude-structured-item-translation'

const UNSUPPORTED_MODEL =
  /^API Error: 400 The supported API model names are [\w./:-]+(?:, [\w./:-]+)*, but you passed ([\w./:-]+)\.(?: \(request_id: [^()\s]+\))?$/

const MODEL_NOT_EXIST = 'API Error: 400 Model not exist.'

// Claude Code 2.1.332 maps this gateway response to a synthetic, untyped API error.
function claudeGatewayErrorText(frame: Record<string, unknown>): string | null {
  if (
    frame.error !== 'unknown' ||
    frame.is_api_error_message !== true ||
    frame.api_error_status !== 400
  ) {
    return null
  }
  const reply = claudeRecord(frame.message)
  const content = reply?.content
  if (
    reply?.role !== 'assistant' ||
    reply.model !== '<synthetic>' ||
    !Array.isArray(content) ||
    content.length !== 1
  ) {
    return null
  }
  const part = claudeRecord(content[0])
  return part?.type === 'text' && typeof part.text === 'string' ? part.text : null
}

/** A gateway's model refusal and the model it names, or null for any other assistant frame. */
export function claudeGatewayModelRefusal(frame: Record<string, unknown>) {
  const text = claudeGatewayErrorText(frame)
  const unsupported = text === null ? null : UNSUPPORTED_MODEL.exec(text)
  if (text === null || (!unsupported && text !== MODEL_NOT_EXIST)) {
    return null
  }
  return {
    model: unsupported?.[1],
    providerFrame: {
      provider: 'claude',
      kind: 'message:assistant',
      payload: boundPayload(text, PROVIDER_FRAME_PAYLOAD_LIMITS)
    }
  }
}

/** Whether Claude's `set_model` error says the provider has no such model. */
export function isClaudeModelSwitchRefusal(error: string): boolean {
  // Claude drops the sentence's final period here; older versions quote the JSON body.
  const words = error
    .replace(/^API error: 400 (?:\{.*?"message":\s*")?/, 'API Error: 400 ')
    .replace(/(?:"[,}].*)?(?: \u00b7 model not changed)?$/, '')
  return (
    /^Model '[^']+' not found$/.test(words) ||
    [words, `${words}.`].some((text) => text === MODEL_NOT_EXIST || UNSUPPORTED_MODEL.test(text))
  )
}
