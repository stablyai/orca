import {
  boundPayload,
  PROVIDER_FRAME_PAYLOAD_LIMITS
} from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import { claudeAssistantText } from './claude-auth-error-classification'
import { claudeRecord, claudeText } from './claude-structured-item-translation'

const REPORT_PARAGRAPH = /^(?:Details|Message ID|Learn more):/

/** Claude's own sentences: its error prefix, bare links and report ids stay behind Details. */
function claudeRefusalSentence(text: string, links: unknown): string {
  let sentence = text.replace(/^API Error:\s*/, '')
  for (const link of Array.isArray(links) ? links.map(claudeRecord) : []) {
    const shown = claudeText(link?.text)
    if (shown) {
      const label = link?.kind === 'learn_more' ? '' : (claudeText(link?.label) ?? '')
      sentence = sentence.replace(shown, () => label)
    }
  }
  return sentence
    .split('\n\n')
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph && !REPORT_PARAGRAPH.test(paragraph))
    .join(' ')
}

/** Claude's synthetic reply when the model refused and no other model took over. */
export function claudeRefusalNotice(message: Record<string, unknown>) {
  if (
    message.is_api_error_message !== true ||
    claudeRecord(message.message)?.stop_reason !== 'refusal'
  ) {
    return null
  }
  const text = claudeAssistantText(message).trim()
  return {
    sentence: claudeRefusalSentence(text, claudeRecord(message.api_error_params)?.links),
    providerFrame: {
      provider: 'claude',
      kind: 'message:assistant',
      payload: boundPayload(text, PROVIDER_FRAME_PAYLOAD_LIMITS)
    }
  }
}
