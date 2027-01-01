import {
  boundPayload,
  PROVIDER_FRAME_PAYLOAD_LIMITS
} from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import { claudeRecord } from './claude-structured-item-translation'

const UNSUPPORTED_MODEL =
  /^API Error: 400 The supported API model names are [\w./:@-]+(?:, [\w./:@-]+)*, but you passed ([\w./:@-]+)\.(?: \(request_id: [^()\s]+\))?$/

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

/** The refusal in Claude's `set_model` error, with the model it names; null for any other error. */
export function claudeModelSwitchRefusal(error: string): { model?: string } | null {
  const notFound = /^Model '([^']+)' not found(?:\. Try '[^']+' instead)?$/.exec(error)
  if (notFound) {
    return { model: notFound[1] }
  }
  // Claude drops the sentence's final period. It quotes a body only when it found no message in it.
  const text = error
    .replace(/^API error: /, 'API Error: ')
    .replace(/\.?(?: \u00b7 model not changed)?$/, '')
  const unsupported = UNSUPPORTED_MODEL.exec(text) ?? UNSUPPORTED_MODEL.exec(`${text}.`)
  return unsupported || `${text}.` === MODEL_NOT_EXIST ? { model: unsupported?.[1] } : null
}
