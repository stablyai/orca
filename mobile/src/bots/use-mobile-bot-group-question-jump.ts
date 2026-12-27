import { useCallback, useEffect, useEffectEvent, useReducer, useRef, type RefObject } from 'react'
import type { HostInstance, ScrollViewInstance } from 'react-native'
import type { BotGroupTranscript } from '../../../src/shared/bots/groups/bot-group-transcript'

export type MobileBotGroupQuestionJump = {
  /** Keeps a drawn post or turn, by its id. */
  drawn: (id: string, view: HostInstance) => () => void
  open: (id: string) => void
}

/** Goes to the post or turn an answer replies to, loading earlier pages until it is drawn. */
export function useMobileBotGroupQuestionJump(
  scrollRef: RefObject<ScrollViewInstance | null>,
  data: BotGroupTranscript | null,
  loadEarlier: (() => void) | undefined,
  releaseFollow: () => void
): { jump: MobileBotGroupQuestionJump; cancel: () => void } {
  const views = useRef(new Map<string, HostInstance>())
  const wanted = useRef<string | null>(null)
  const [asked, ask] = useReducer((count: number) => count + 1, 0)
  const goOn = useEffectEvent(() => {
    if (wanted.current === null) {
      return
    }
    const view = views.current.get(wanted.current)
    const scroll = scrollRef.current
    const content = scroll?.getInnerViewRef()
    if (!view && data?.hasEarlier && loadEarlier) {
      loadEarlier()
      return
    }
    wanted.current = null
    if (view && scroll && content) {
      releaseFollow()
      view.measureLayout(content, (_x, y) => scroll.scrollTo({ y, animated: false }))
    }
  })
  useEffect(() => goOn(), [data, asked])
  const drawn = useCallback((id: string, view: HostInstance) => {
    views.current.set(id, view)
    return () => {
      views.current.delete(id)
    }
  }, [])
  const open = useCallback((id: string) => {
    wanted.current = id
    ask()
  }, [])
  const cancel = useCallback(() => {
    wanted.current = null
  }, [])
  return { jump: { drawn, open }, cancel }
}
