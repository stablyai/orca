import { createContext, useMemo, useState } from 'react'
import { NATIVE_CHAT_STREAMING_ID } from '../../../../../../src/shared/native-chat/transcript/streaming/native-chat-streaming'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  createScopedNativeChatReplyRevealTracker,
  nativeChatReplyRevealTrackerFor,
  trackNativeChatReplyRows,
  type NativeChatReplyReveals
} from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-reply-reveals'
import { useReducedMotionEnabled } from '../../../../platform/accessibility/use-reduced-motion'

// Retain reveal state above list remounts/view toggles so replies resume instead of replaying.
export type MobileNativeChatReplyReveals = NativeChatReplyReveals & { reducedMotion: boolean }

export const MobileNativeChatReplyRevealsContext =
  createContext<MobileNativeChatReplyReveals | null>(null)

export function useMobileNativeChatReplyReveals(
  folded: readonly NativeChatMessage[],
  streaming: boolean,
  scopeKey: string
): MobileNativeChatReplyReveals {
  const [held] = useState(() => createScopedNativeChatReplyRevealTracker(scopeKey))
  const rowKeys = useMemo(() => {
    const keys = folded.map((message) => message.id)
    return streaming ? [...keys, NATIVE_CHAT_STREAMING_ID] : keys
  }, [folded, streaming])
  const loaded = useMemo(() => new Set(rowKeys), [rowKeys])
  const reveals = trackNativeChatReplyRows(
    nativeChatReplyRevealTrackerFor(held, scopeKey),
    rowKeys,
    loaded
  )
  // Default to reduced motion until the OS preference is known.
  const reducedMotion = useReducedMotionEnabled() !== false
  return useMemo(() => ({ ...reveals, reducedMotion }), [reveals, reducedMotion])
}
