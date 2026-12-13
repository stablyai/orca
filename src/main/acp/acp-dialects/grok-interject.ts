import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { ContentBlock } from '../generated/acp-protocol.generated'
import type { AcpDialect } from './acp-dialect'

const queuedSchema = lazyZodSchema(() =>
  z.looseObject({ result: z.looseObject({ status: z.literal('queued') }) })
)

/** `_x.ai/interject` lets the running tool finish; the model reads the message at its next step.
 *  Why: cancelling a Grok prompt to restart it kills its running foreground tool. */
export const grokInterject: NonNullable<AcpDialect['steeringRequest']> = {
  request: (sessionId, prompt) => {
    const texts: string[] = []
    const images: ContentBlock[] = []
    for (const block of prompt) {
      if (block.type === 'text') {
        texts.push(block.text)
      } else if (block.type === 'image') {
        images.push(block)
      } else {
        // Interject carries only text and images; other blocks take the cancel-and-restart path.
        return undefined
      }
    }
    if (texts.length === 0 && images.length === 0) {
      return undefined
    }
    return {
      method: '_x.ai/interject',
      params: { sessionId, text: texts.join('\n\n'), ...(images.length ? { content: images } : {}) }
    }
  },
  injected: (value) => queuedSchema.safeParse(value).success
}
