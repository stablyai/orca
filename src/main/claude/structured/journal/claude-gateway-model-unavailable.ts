import {
  boundPayload,
  PROVIDER_FRAME_PAYLOAD_LIMITS
} from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import { claudeRecord } from './claude-structured-item-translation'

// Claude Code 2.1.332 maps this gateway response to a synthetic, untyped API error.
function claudeGatewayModelUnavailableDetail(frame: Record<string, unknown>): string | null {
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
  if (part?.type !== 'text' || typeof part.text !== 'string') {
    return null
  }
  return part.text === 'API Error: 400 Model not exist.' ||
    /^API Error: 400 The supported API model names are [\w./:-]+(?:, [\w./:-]+)*, but you passed [\w./:-]+\.(?: \(request_id: [^()\s]+\))?$/.test(
      part.text
    )
    ? part.text
    : null
}

/** The provider frame for a gateway's model refusal, or null for any other assistant frame. */
export function claudeGatewayModelUnavailableFrame(frame: Record<string, unknown>) {
  const detail = claudeGatewayModelUnavailableDetail(frame)
  return detail
    ? {
        provider: 'claude',
        kind: 'message:assistant',
        payload: boundPayload(detail, PROVIDER_FRAME_PAYLOAD_LIMITS)
      }
    : null
}
