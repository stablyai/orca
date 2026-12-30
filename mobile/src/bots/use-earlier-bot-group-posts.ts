import { useCallback, useRef, useState } from 'react'
import {
  earlierBotGroupPage,
  type BotGroupTranscript,
  type BotGroupTranscriptAction,
  type ReadRoom
} from '../../../src/shared/bots/groups/bot-group-transcript'
import type { OlderPagePhase } from '../session/native-chat/transcript/ingestion/use-mobile-older-page-loader'
import type { LoadEarlier } from './use-mobile-bot-group-question-jump'

/** Loads a room's earlier posts a page at a time, and says how the last one went. */
export function useEarlierBotGroupPosts(data: BotGroupTranscript | null) {
  const [earlierPhase, setEarlierPhase] = useState<OlderPagePhase>('idle')
  const page = useRef<ReturnType<typeof earlierBotGroupPage>>(null)
  const atRestRef = useRef<() => Promise<void>>(undefined)
  /** Reads pages through `read` until the returned stop. */
  const startEarlier = useCallback(
    (read: ReadRoom, apply: (action: BotGroupTranscriptAction) => void) => {
      let stopped = false
      setEarlierPhase('idle')
      page.current = earlierBotGroupPage(
        async (query) => {
          const answer = await read(query)
          await atRestRef.current?.()
          return answer
        },
        apply,
        () => setEarlierPhase('failed'),
        () => !stopped
      )
      return () => {
        stopped = true
        page.current = null
      }
    },
    []
  )
  const loadEarlier = useCallback<LoadEarlier>(
    (atRest) => {
      const load = data?.hasEarlier ? page.current : null
      if (!load) {
        return undefined
      }
      atRestRef.current = atRest
      setEarlierPhase('loading')
      return load(data).finally(() =>
        setEarlierPhase((phase) => (phase === 'loading' ? 'idle' : phase))
      )
    },
    [data]
  )
  return { earlierPhase, loadEarlier, startEarlier }
}
