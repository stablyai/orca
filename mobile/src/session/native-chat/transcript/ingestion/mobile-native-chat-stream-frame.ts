import {
  applyAppend,
  replaceList
} from '../../../../../../src/shared/native-chat/transcript/streaming/native-chat-merge'
import { translate } from '../../../../i18n/mobile-i18n'
import { hostCopyMessageText } from '../../host-copy-text'
import type { NativeChatMerger } from '../../../../../../src/shared/native-chat/transcript/streaming/native-chat-merge'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { NativeChatTranscriptFrame } from '../../../../../../src/shared/native-chat/transcript/streaming/native-chat-transcript-frames'

type SnapshotFrame = Extract<NativeChatTranscriptFrame, { type: 'snapshot' }>

// Every field optional: a frame is read before it is checked. `message` is a transport error's text.
export type MobileNativeChatStreamFrame = { type?: string; message?: string } & Partial<
  Omit<SnapshotFrame, 'type'>
>

export type AppliedMobileNativeChatFrame =
  | { kind: 'ignored' }
  | { kind: 'error'; error: string }
  | {
      kind: 'messages'
      messages: NativeChatMessage[]
      hasMore?: boolean
      beforeOffset?: number
      cursorInvalidated?: boolean
      rowsRemoved?: boolean
      // Reset paging to the frame’s cursor when the retained window is replaced.
      windowReplaced?: boolean
      // Keep the read open until this subscription delivers the real transcript.
      pending?: boolean
    }

function retainedTailOverlap(
  merger: NativeChatMerger,
  messages: readonly NativeChatMessage[],
  hasMore: boolean | undefined,
  checkRowOffsets: boolean
): { start: number; removed: boolean } | null {
  const firstIndex = messages[0] ? merger.indexById.get(messages[0].id) : undefined
  if (firstIndex === undefined) {
    return null
  }
  // hasMore false proves older retained rows were removed, even if the newest ids still match.
  if (hasMore === false && firstIndex > 0) {
    return null
  }
  let expectedIndex = firstIndex
  let sawNewMessage = false
  let skipped = false
  let lastOffset = -1
  for (const message of messages) {
    if (checkRowOffsets) {
      const offset = message.transcriptOffset
      if (offset === undefined || !Number.isSafeInteger(offset) || offset < lastOffset) {
        return null
      }
      lastOffset = offset
    }
    const existingIndex = merger.indexById.get(message.id)
    if (existingIndex === undefined) {
      sawNewMessage = true
    } else if (sawNewMessage || existingIndex < expectedIndex) {
      return null
    } else if (
      checkRowOffsets &&
      (message.timestamp !== merger.list[existingIndex].timestamp ||
        message.role !== merger.list[existingIndex].role ||
        message.transcriptOffset !== merger.list[existingIndex].transcriptOffset)
    ) {
      return null
    } else {
      skipped ||= existingIndex !== expectedIndex
      expectedIndex = existingIndex + 1
    }
  }
  const removed = skipped || expectedIndex !== merger.list.length
  // Only a database window of known, ordered rows at their original offsets can prove a deletion.
  if (removed && (!checkRowOffsets || sawNewMessage || firstIndex === 0)) {
    return null
  }
  return { start: firstIndex, removed }
}

export function applyMobileNativeChatStreamFrame(args: {
  merger: NativeChatMerger
  frame: MobileNativeChatStreamFrame
  limit: number
  replaceSnapshot: boolean
  retainOpenCodePages: boolean
}): AppliedMobileNativeChatFrame {
  const { merger, frame, limit, replaceSnapshot } = args
  if (frame.type === 'error') {
    return {
      kind: 'error',
      error: hostCopyMessageText(
        frame.message ??
          frame.error ??
          translate('chat.streamFrame.streamFailed', 'Transcript stream failed')
      )
    }
  }
  // The subscription owns its token, so an unsolicited end means its feed died.
  if (frame.type === 'end') {
    return {
      kind: 'error',
      error: translate('chat.streamFrame.streamEnded', 'Transcript stream ended')
    }
  }
  if (frame.type !== 'snapshot' && frame.type !== 'replacement' && frame.type !== 'appended') {
    return { kind: 'ignored' }
  }
  if (frame.error) {
    return { kind: 'error', error: hostCopyMessageText(frame.error) }
  }
  if (!Array.isArray(frame.messages)) {
    return { kind: 'ignored' }
  }
  const pending = frame.type === 'snapshot' && frame.pending === true
  // OpenCode re-sends the whole tail for a single edited or deleted row.
  const refresh =
    args.retainOpenCodePages &&
    frame.hasMore === true &&
    frame.type !== 'appended' &&
    !pending &&
    typeof frame.beforeOffset === 'number' &&
    frame.beforeOffset === frame.messages[0]?.transcriptOffset
  const replay =
    !args.retainOpenCodePages && frame.type === 'snapshot' && (!replaceSnapshot || frame.resumed)
  const overlap =
    (replay || refresh) && merger.list.length > 0
      ? retainedTailOverlap(merger, frame.messages, frame.hasMore, refresh)
      : null
  if (frame.type !== 'appended' && (!overlap || (overlap.removed && frame.resumed))) {
    replaceList(merger, frame.messages)
    return {
      kind: 'messages',
      messages: merger.list,
      hasMore: frame.hasMore,
      windowReplaced: true,
      ...(pending ? { pending: true } : {}),
      ...(frame.beforeOffset == null ? {} : { beforeOffset: frame.beforeOffset })
    }
  }
  if (overlap?.removed) {
    // Replace the entire checked suffix so absent rows disappear before the older-page refresh.
    replaceList(merger, [...merger.list.slice(0, overlap.start), ...frame.messages])
    return { kind: 'messages', messages: merger.list, rowsRemoved: true }
  }
  const previousFirstId = merger.list[0]?.id
  const messages = applyAppend(merger, frame.messages, limit)
  const cursorInvalidated = Boolean(previousFirstId && messages[0]?.id !== previousFirstId)
  const replayStillStartsAtOldest = overlap?.start === 0
  return {
    kind: 'messages',
    messages,
    ...(pending ? { pending: true } : {}),
    // Trimming the oldest row invalidates the snapshot byte cursor.
    ...(cursorInvalidated ? { cursorInvalidated: true } : {}),
    // Trimmed replays create page-able history; otherwise only a replay sharing our oldest row owns its metadata.
    ...(overlap && cursorInvalidated
      ? { hasMore: true }
      : replayStillStartsAtOldest
        ? {
            ...(frame.hasMore == null ? {} : { hasMore: frame.hasMore }),
            ...(frame.beforeOffset == null ? {} : { beforeOffset: frame.beforeOffset })
          }
        : {})
  }
}
