import { createContext, useMemo } from 'react'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { nativeChatNoticeBlock } from '#shared/native-chat/transcript/notices/native-chat-notice'
import type { NativeChatLiveSession } from '../../session/terminal/read/native-chat-live-session-contract'
import type { NativeChatForkSurface } from './use-native-chat-fork'
import type { NativeChatSideChatForkPoint } from './native-chat-side-chat-fork-point'

/** The fork the pane's responses offer; absent where the chat cannot fork. */
export const NativeChatForkContext = createContext<NativeChatForkSurface | undefined>(undefined)

/** Only the current writer conflict can offer the transcript's last finished reply. */
type LockedFork = { noticeId: string; throughItemId: string }
export const NativeChatLockedForkContext = createContext<LockedFork | null>(null)

export function useNativeChatLockedFork(
  session: NativeChatLiveSession,
  newest: NativeChatMessage | undefined,
  point: NativeChatSideChatForkPoint | null
): LockedFork | null {
  const noticeId =
    point?.kind === 'ready' &&
    session.agent === 'codex' &&
    session.readCurrent &&
    !session.returnToLive &&
    newest?.role === 'system' &&
    nativeChatNoticeBlock(newest.blocks)?.failure?.kind === 'conversationOpenElsewhere'
      ? newest.id
      : null
  const throughItemId = point?.kind === 'ready' ? point.throughItemId : null
  return useMemo(
    () => (noticeId && throughItemId ? { noticeId, throughItemId } : null),
    [noticeId, throughItemId]
  )
}

/** Opens the chat a "Forked from" divider names; absent where the pane cannot open chats. */
export const NativeChatForkedFromContext = createContext<
  ((sourceSessionId: string) => void) | undefined
>(undefined)

/** Hears the newest response the drawn transcript offers Fork on, for `/btw`; absent without `/btw`. */
export const NativeChatSideChatForkPointContext = createContext<
  ((point: NativeChatSideChatForkPoint) => void) | undefined
>(undefined)
