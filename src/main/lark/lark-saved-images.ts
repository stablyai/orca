// Images saved from authorized Lark messages, selected for a turn only by an opaque message ref.
import { randomUUID } from 'node:crypto'
import { BoundedMap } from '../../shared/collections/bounded-map'
import {
  askerImageLimits,
  MAX_ASKER_IMAGES,
  type AskerImages
} from '../external-conversations/connector-asker-images'

export type SavedImage = { path: string; size: number }

// Only the bridge supplies a message ref. A line typed into a post never selects a local file.
const savedImages = new BoundedMap<string, SavedImage[]>({ maxEntries: 500 })

export const larkAskerImages: AskerImages = async ({ asker, later, agent, signal }) => {
  const limits = askerImageLimits(agent)
  let remaining = limits.total
  const paths: string[] = []
  for (const from of [asker, ...(later ?? []).map((m) => m.asker)]) {
    for (const image of savedImages.get(from?.messageRef ?? '') ?? []) {
      if (signal.aborted || paths.length >= MAX_ASKER_IMAGES) {
        return paths
      }
      if (image.size <= limits.image && image.size <= remaining) {
        paths.push(image.path)
        remaining -= image.size
      }
    }
  }
  return paths
}

export type Saved = { line: string; image?: SavedImage; author?: string; notice?: string }
export type LarkPrompt = { text: string; messageRef?: string }
export function composePrompt(text: string | null, kept: Saved[]): LarkPrompt {
  const prompt = [text, kept.map((item) => item.line).join('\n')].filter(Boolean).join('\n\n')
  const images = kept.flatMap((item) => (item.image ? [item.image] : []))
  if (!images.length) {
    return { text: prompt }
  }
  const messageRef = `lark:${randomUUID()}`
  savedImages.set(messageRef, images)
  return { text: prompt, messageRef }
}

export function forgetSavedImages(messageRef: string | undefined): void {
  if (messageRef) {
    savedImages.delete(messageRef)
  }
}
