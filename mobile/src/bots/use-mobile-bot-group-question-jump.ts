import { useCallback, useEffect, useEffectEvent, useReducer, useRef, type RefObject } from 'react'
import type { HostInstance, ScrollViewInstance } from 'react-native'
import type { BotGroupTranscript } from '../../../src/shared/bots/groups/bot-group-transcript'

export type MobileBotGroupQuestionJump = {
  /** Keeps a drawn post or turn, by its id. */
  drawn: (id: string, view: HostInstance) => () => void
  open: (id: string) => void
}

export type LoadEarlier = () => Promise<boolean | undefined> | undefined

/** Goes to the post or turn an answer replies to, loading earlier pages until it is drawn. */
export function useMobileBotGroupQuestionJump(
  scrollRef: RefObject<ScrollViewInstance | null>,
  data: BotGroupTranscript | null,
  loadEarlier: LoadEarlier | undefined,
  releaseFollow: () => void
): { jump: MobileBotGroupQuestionJump; cancel: () => void } {
  const views = useRef(new Map<string, HostInstance>())
  const wanted = useRef<string | null>(null)
  const [asked, ask] = useReducer((count: number) => count + 1, 0)
  const cancel = useCallback(() => {
    wanted.current = null
  }, [])
  const goOn = useEffectEvent(() => {
    if (wanted.current === null) {
      return
    }
    const view = views.current.get(wanted.current)
    const content = scrollRef.current?.getInnerViewRef()
    if (!view && data?.hasEarlier && loadEarlier) {
      // Read but unchanged: the room had moved past it, so ask for the next.
      void loadEarlier()?.then((read) => (read ? ask() : read === false && cancel()))
      return
    }
    wanted.current = null
    if (view && content) {
      releaseFollow()
      view.measureLayout(content, (_x, y) => scrollRef.current?.scrollTo({ y, animated: false }))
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
  return { jump: { drawn, open }, cancel }
}
