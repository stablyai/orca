import type {
  NativeChatBlock,
  NativeChatMessage,
  NativeChatTextBlock
} from '../../../../../shared/native-chat/native-chat-types'
import { sliceAtCodeUnitLimit } from '../../../../../shared/text/surrogate-safe-text-slice'
import { TRUNCATION_MARKER } from './worker-transcript-payload'

/** Its beginning stays, so a reader gets the start of a reply too large for one page. */
export function fitTranscriptMessage(
  message: NativeChatMessage,
  maxBytes: number
): NativeChatMessage {
  const kept: NativeChatBlock[] = []
  let bytes = jsonBytes({ ...message, blocks: [] })
  for (const block of message.blocks) {
    const separator = kept.length > 0 ? 1 : 0
    const size = jsonBytes(block) + separator
    if (bytes + size > maxBytes) {
      const cut = block.type === 'text' ? textFitting(block, maxBytes - bytes - separator) : null
      return { ...message, blocks: cut ? [...kept, cut] : kept }
    }
    kept.push(block)
    bytes += size
  }
  return message
}

/** null when not even the cut mark fits. */
function textFitting(block: NativeChatTextBlock, maxBytes: number): NativeChatTextBlock | null {
  const cutTo = (units: number): NativeChatTextBlock => ({
    ...block,
    text: `${sliceAtCodeUnitLimit(block.text, units)}${TRUNCATION_MARKER}`
  })
  const fits = (units: number) => jsonBytes(cutTo(units)) <= maxBytes
  if (!fits(0)) {
    return null
  }
  let low = 0
  let high = block.text.length
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (fits(middle)) {
      low = middle
    } else {
      high = middle - 1
    }
  }
  return cutTo(low)
}

const jsonBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8')
