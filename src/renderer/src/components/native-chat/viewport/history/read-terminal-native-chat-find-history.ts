import type { NativeChatReadSessionResult } from '../../../../../../preload/api/native-chat/native-chat-api'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { collectNativeChatFindHistory } from './collect-native-chat-find-history'
import type { NativeChatFindHistoryRequest } from './native-chat-pagination'

type TranscriptPage = Extract<NativeChatReadSessionResult, { messages: NativeChatMessage[] }>

export function readTerminalNativeChatFindHistory({
  find,
  initial,
  opaqueCursor,
  read,
  superseded,
  reaches
}: {
  find: NativeChatFindHistoryRequest
  initial: number
  opaqueCursor: boolean
  read: (beforeOffset: number) => Promise<NativeChatReadSessionResult>
  superseded: () => boolean
  reaches?: (row: NativeChatMessage) => boolean
}) {
  return collectNativeChatFindHistory<number, TranscriptPage>({
    find,
    initial,
    superseded,
    read: async (beforeOffset) => {
      const page = await read(beforeOffset)
      return 'messages' in page ? page : null
    },
    advance: (page, beforeOffset) =>
      page.hasMore &&
      page.beforeOffset !== undefined &&
      (opaqueCursor || page.beforeOffset < beforeOffset)
        ? page.beforeOffset
        : null,
    contains: (page, entryId) => page.messages.some(reaches ?? ((row) => row.id === entryId))
  })
}
