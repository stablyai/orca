import type { JSONContent } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import {
  botMentionsAt,
  type BotMention
} from '../../../../../../src/shared/bots/turns/bot-mention-context'
import * as botMention from '../../../../../../src/shared/native-chat/input/composer/dom/bot-mention'
import { sentImagePromptMarkers } from '../../../../../../src/shared/native-chat/transcript/images/native-chat-sent-image-prompt-markers'

export const IMAGE_REFERENCE_NODE = 'mobileImageReference'

export const imageMarker = (number: unknown): string => `[Image #${String(number)}]`

export type ImageMarkerSpan = { number: number; start: number; end: number }

const EMPTY_MARKERS: readonly ImageMarkerSpan[] = []
const EMPTY_MENTIONS: readonly (BotMention & { start: number; end: number })[] = []

/** Each `[Image #N]` in `text` that names one of the `imageCount` attached photos, outside code. */
export const imageMarkersAt = (text: string, imageCount: number): ImageMarkerSpan[] => {
  if (imageCount <= 0) {
    return []
  }
  const found: ImageMarkerSpan[] = []
  for (const marker of sentImagePromptMarkers(text)) {
    const { number, start, end } = marker
    if (number >= 1 && number <= imageCount && text.slice(start, end) === imageMarker(number)) {
      found.push(marker)
    }
  }
  return found
}

type LineTokenVisitor = {
  onText: (from: number, to: number) => boolean
  onBotMention: (mention: BotMention) => boolean
  onImage: (number: number) => boolean
}

function scanLine(
  line: string,
  lineStart: number,
  markers: readonly ImageMarkerSpan[],
  markerFrom: number,
  markerTo: number,
  visitor: LineTokenVisitor
): boolean {
  const mentions = line.includes('[Bot: ') ? botMentionsAt(line) : EMPTY_MENTIONS
  let markerIndex = markerFrom
  const scanTextSegment = (segStart: number, segEnd: number): boolean => {
    let at = segStart
    while (markerIndex < markerTo) {
      const marker = markers[markerIndex]
      const relStart = marker.start - lineStart
      if (relStart < at) {
        markerIndex++
        continue
      }
      if (relStart >= segEnd) {
        break
      }
      const relEnd = marker.end - lineStart
      if (relEnd > segEnd) {
        break
      }
      if (relStart > at && !visitor.onText(at, relStart)) {
        return false
      }
      if (!visitor.onImage(marker.number)) {
        return false
      }
      at = relEnd
      markerIndex++
    }
    return at >= segEnd || visitor.onText(at, segEnd)
  }

  let textPos = 0
  for (let i = 0; i < mentions.length; i++) {
    const mention = mentions[i]
    if (mention.start > textPos && !scanTextSegment(textPos, mention.start)) {
      return false
    }
    if (!visitor.onBotMention(mention)) {
      return false
    }
    textPos = mention.end
  }
  return textPos >= line.length || scanTextSegment(textPos, line.length)
}

export function lineContent(
  line: string,
  lineStart: number,
  markers: readonly ImageMarkerSpan[],
  markerFrom: number,
  markerTo: number
): JSONContent[] {
  const parts: JSONContent[] = []
  scanLine(line, lineStart, markers, markerFrom, markerTo, {
    onText: (from, to) => {
      parts.push({ type: 'text', text: line.slice(from, to) })
      return true
    },
    onBotMention: (mention) => {
      parts.push({
        type: botMention.BOT_MENTION_NODE,
        attrs: {
          id: mention.id,
          name: mention.name,
          chatId: mention.chatId ?? '',
          server: mention.server ?? '',
          client: mention.client ?? ''
        }
      })
      return true
    },
    onImage: (number) => {
      parts.push({ type: IMAGE_REFERENCE_NODE, attrs: { number } })
      return true
    }
  })
  return parts
}

export function sameLine(
  block: ProseMirrorNode,
  line: string,
  lineStart: number,
  markers: readonly ImageMarkerSpan[],
  markerFrom: number,
  markerTo: number
): boolean {
  let childIndex = 0
  const childCount = block.childCount
  const matched = scanLine(line, lineStart, markers, markerFrom, markerTo, {
    onText: (from, to) => {
      if (childIndex >= childCount) {
        return false
      }
      const child = block.child(childIndex++)
      const text = child.text
      return (
        child.isText &&
        text !== undefined &&
        text.length === to - from &&
        line.startsWith(text, from)
      )
    },
    onBotMention: (mention) => {
      if (childIndex >= childCount) {
        return false
      }
      const child = block.child(childIndex++)
      const { attrs } = child
      return (
        child.type.name === botMention.BOT_MENTION_NODE &&
        attrs.id === mention.id &&
        attrs.name === mention.name &&
        attrs.chatId === (mention.chatId ?? '') &&
        attrs.server === (mention.server ?? '') &&
        attrs.client === (mention.client ?? '')
      )
    },
    onImage: (number) => {
      if (childIndex >= childCount) {
        return false
      }
      const child = block.child(childIndex++)
      return child.type.name === IMAGE_REFERENCE_NODE && child.attrs.number === number
    }
  })
  return matched && childIndex === childCount
}

export function indexDraftLines(text: string, imageCount: number) {
  const lines = text.split('\n')
  const markers: readonly ImageMarkerSpan[] =
    imageCount > 0 ? imageMarkersAt(text, imageCount) : EMPTY_MARKERS
  if (markers.length === 0) {
    return { lines, markers, lineStarts: null, markerEnds: null }
  }
  const lineStarts: number[] = []
  const markerEnds: number[] = []
  let offset = 0
  let next = 0
  for (let i = 0; i < lines.length; i++) {
    lineStarts.push(offset)
    const lineEnd = offset + lines[i].length
    offset = lineEnd + 1
    while (next < markers.length && markers[next].end <= lineEnd) {
      next++
    }
    markerEnds.push(next)
  }
  return { lines, markers, lineStarts, markerEnds }
}

/** Lines of `text.slice(from, to)`: bot tokens and attached photos' `[Image #N]` (judged in all of `text`) as pills. */
export function promptLinesIn(
  text: string,
  imageCount: number,
  from: number,
  to: number,
  precomputedMarkers?: readonly ImageMarkerSpan[]
): JSONContent[][] {
  const markers: readonly ImageMarkerSpan[] =
    precomputedMarkers ?? (imageCount > 0 ? imageMarkersAt(text, imageCount) : EMPTY_MARKERS)
  const lines = text.slice(from, to).split('\n')
  const result: JSONContent[][] = []
  let next = 0
  let lineStart = from
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const lineEnd = lineStart + line.length
    while (next < markers.length && markers[next].start < lineStart) {
      next++
    }
    const markerFrom = next
    while (next < markers.length && markers[next].end <= lineEnd) {
      next++
    }
    result.push(lineContent(line, lineStart, markers, markerFrom, next))
    lineStart = lineEnd + 1
  }
  return result
}

/** Each line's bot tokens and attached photos' `[Image #N]` as pills; code and the rest stay text. */
export const promptLines = (text: string, imageCount: number): JSONContent[][] =>
  promptLinesIn(text, imageCount, 0, text.length)

export const mobilePromptDocument = (text: string, imageCount = 0): JSONContent => ({
  type: 'doc',
  content: promptLines(text, imageCount).map((content) => ({ type: 'paragraph', content }))
})
