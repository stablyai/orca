import { useEffect, useRef } from 'react'
import type { StructuredAgentSessionState } from '../../../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import {
  NATIVE_CHAT_USAGE_LIMIT_LOOKBACK_PAGES,
  nativeChatUsageLimitCutNeedsOlderRows
} from '../../../../../../src/shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'

/** Pages back past a no-work wake turn to the turn its usage limit ended, one counted page per head. */
export function useMobileUsageLimitLookback(args: {
  state: StructuredAgentSessionState
  sessionKey: string | null
  loadingEarlier: boolean
  loadEarlier: (maxPages: number) => void
}): void {
  const { state, sessionKey, loadingEarlier, loadEarlier } = args
  const hiddenIn =
    state.status === 'ready' &&
    state.hasOlder &&
    nativeChatUsageLimitCutNeedsOlderRows(state.items, state.submissions, state.latestTurn)
      ? `${sessionKey}:${state.epoch}`
      : null
  const headSequence = state.items[0]?.sequence
  const lookbackRef = useRef<{ chat: string | null; heads: Set<number> }>({
    chat: null,
    heads: new Set()
  })
  useEffect(() => {
    if (lookbackRef.current.chat !== hiddenIn) {
      lookbackRef.current = { chat: hiddenIn, heads: new Set() }
    }
    const { heads } = lookbackRef.current
    if (
      hiddenIn === null ||
      headSequence === undefined ||
      loadingEarlier ||
      heads.has(headSequence) ||
      heads.size >= NATIVE_CHAT_USAGE_LIMIT_LOOKBACK_PAGES
    ) {
      return
    }
    heads.add(headSequence)
    loadEarlier(1)
  }, [headSequence, hiddenIn, loadEarlier, loadingEarlier])
}
