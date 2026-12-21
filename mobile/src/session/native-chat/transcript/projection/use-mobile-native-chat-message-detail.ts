import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer } from 'react'
import { recomputeOn } from '../../../../hooks/recompute-on'
import {
  isTextBlock,
  type NativeChatMessage
} from '../../../../../../src/shared/native-chat/native-chat-types'
import { projectStructuredItemToNativeChat } from '../../../../../../src/shared/agent-session/view/structured-agent-session-projection'
import { importedPiSourceId } from '../../../../../../src/shared/native-chat/transcript/messages/native-chat-imported-reasoning'
import { readMobileNativeChatItem } from './mobile-native-chat-item-read'
import type { MobileNativeChatVisualSource } from '../../visual/mobile-native-chat-visual-read'

export type MobileNativeChatMessageDetail = {
  raw(id: string): NativeChatMessage | undefined
  state(id: string): 'available' | 'partial' | 'complete' | null
  load(id: string): Promise<void>
}

function indexMessages(messages: readonly NativeChatMessage[]) {
  const byId = new Map<string, NativeChatMessage>()
  for (const message of messages) {
    byId.set(message.id, message)
  }
  // With duplicate IDs an earlier row can still own a pending read after a new winner arrives.
  const originals = byId.size === messages.length ? null : new Set(messages)
  return {
    raw: (id: string) => byId.get(importedPiSourceId(id)),
    has: (message: NativeChatMessage) => originals?.has(message) ?? byId.get(message.id) === message
  }
}

const NO_MESSAGES = indexMessages([])

/** Substitute the original raw row; image, skill and tool preparation then run once as usual. */
export function useMobileNativeChatMessageDetail(
  messages: NativeChatMessage[],
  source: MobileNativeChatVisualSource | null
): { messages: NativeChatMessage[]; detail: MobileNativeChatMessageDetail | null } {
  const client = source?.client,
    sessionId = source?.sessionId
  const cache = useMemo(
    () =>
      recomputeOn([client, sessionId], () => ({
        live: true,
        has: NO_MESSAGES.has,
        entries: new Map<NativeChatMessage, NativeChatMessage>()
      })),
    [client, sessionId]
  )
  const enabled = source !== null
  const { raw, has } = useMemo(
    () => (enabled ? indexMessages(messages) : NO_MESSAGES),
    [enabled, messages]
  )
  const [revision, refresh] = useReducer((revision: number) => revision + 1, 0)
  useEffect(() => {
    cache.live = true
    return () => {
      cache.live = false
      cache.has = NO_MESSAGES.has
      cache.entries.clear()
    }
  }, [cache])
  useEffect(() => {
    cache.has = has
    for (const original of cache.entries.keys()) {
      if (!has(original)) {
        cache.entries.delete(original)
      }
    }
  }, [cache, has])
  return {
    messages: useMemo(
      () =>
        recomputeOn([revision], () =>
          cache.entries.size === 0
            ? messages
            : messages.map((message) => cache.entries.get(message) ?? message)
        ),
      [cache, messages, revision]
    ),
    detail:
      source === null
        ? null
        : {
            raw,
            state: (id) => {
              const original = raw(id)
              if (!original?.shortened || !original.blocks.some(isTextBlock)) {
                return null
              }
              const loaded = cache.entries.get(original)
              return loaded ? (loaded.shortened ? 'partial' : 'complete') : 'available'
            },
            load: async (id) => {
              const original = raw(id)
              if (!original?.shortened || !original.blocks.some(isTextBlock)) {
                throw new Error('Message unavailable')
              }
              const item = await readMobileNativeChatItem(source, original.id)
              const projected =
                item?.itemId === original.id && item.body.kind === 'message'
                  ? projectStructuredItemToNativeChat(item)
                  : null
              if (!projected?.blocks.some(isTextBlock)) {
                throw new Error('Message unavailable')
              }
              if (cache.live && cache.has(original)) {
                cache.entries.set(original, projected)
                refresh()
              }
            }
          }
  }
}

export function useMobileNativeChatDetailSource(
  itemSource: MobileNativeChatVisualSource | null,
  detail: MobileNativeChatMessageDetail | null
) {
  const committedDetail = useMemo(
    () => recomputeOn([itemSource?.client, itemSource?.sessionId], () => ({ current: detail })),
    [itemSource?.client, itemSource?.sessionId]
  )
  useLayoutEffect(() => {
    committedDetail.current = detail
  }, [committedDetail, detail])
  const load = useCallback(
    async (id: string) => {
      if (!committedDetail.current) {
        throw new Error('Message unavailable')
      }
      await committedDetail.current.load(id)
    },
    [committedDetail]
  )
  return useMemo(
    () =>
      itemSource ? { ...itemSource, messageDetail: detail ? { ...detail, load } : null } : null,
    [itemSource, detail, load]
  )
}
