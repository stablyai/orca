import {
  useCallback,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useReducer,
  useState,
  type RefObject
} from 'react'
import { useShallow } from '@/store/shallow'
import { animateListFold } from '@/components/ui/list-fold-transition'
import { useNativeChatExpandedTurns } from '../../messages/disclosure/use-native-chat-expanded-turns'
import type { NativeChatTranscriptSlotsInput } from '../slots/native-chat-transcript-input'
import { nativeChatSettledQuietTurns } from '../slots/native-chat-quiet-turn-rows'
import { useNativeChatInBotChat } from '../../messages/rows/native-chat-bot-answer-context'

// A queued turn can already own the activity line when its predecessor settles.
function hasOpenWork(viewport: HTMLElement, key: string, liveTurnKey: string | undefined): boolean {
  return (
    (key === liveTurnKey &&
      viewport.querySelector('[data-native-chat-turn-activity][data-state="open"]') != null) ||
    viewport.querySelector(
      `[data-native-chat-turn-key="${CSS.escape(key)}"] [aria-expanded="true"]:not([data-native-chat-turn-status])`
    ) != null
  )
}

function animateTurnFold(viewport: HTMLElement | null, update: () => void): void {
  animateListFold(viewport, update, '[data-native-chat-scroll]', 'data-native-chat-row-key')
}

export function useNativeChatTurnFoldMotion({
  scrollRef,
  transcriptKey,
  isVisible,
  isWorking,
  liveTurnKey,
  turnKeys,
  turnStatuses,
  messages,
  turnDiffs,
  openedPullRequests,
  reading
}: {
  scrollRef: RefObject<HTMLDivElement | null>
  transcriptKey: string
  isVisible: boolean
  reading: boolean
} & Pick<
  NativeChatTranscriptSlotsInput,
  | 'liveTurnKey'
  | 'turnKeys'
  | 'turnStatuses'
  | 'isWorking'
  | 'messages'
  | 'turnDiffs'
  | 'openedPullRequests'
>) {
  const botChat = useNativeChatInBotChat()
  const [expanded, toggle, expandTurn] = useNativeChatExpandedTurns(transcriptKey)
  // Find also expands turns, but its history hold must survive until navigation lands.
  const [turnToggleRevision, noteTurnToggle] = useReducer((value: number) => value + 1, 0)
  const onToggleExpandedTurn = useCallback(
    (key: string) =>
      animateTurnFold(scrollRef.current, () => {
        toggle(key)
        noteTurnToggle()
      }),
    [scrollRef, toggle]
  )

  const live =
    isVisible &&
    isWorking &&
    liveTurnKey !== undefined &&
    turnStatuses.active?.workedSeconds === null &&
    !turnStatuses.completedByTurn[liveTurnKey]
      ? liveTurnKey
      : undefined
  const [watched, setWatched] = useState(() => ({
    transcriptKey,
    keys: live === undefined ? [] : [live]
  }))
  const seen = isVisible && watched.transcriptKey === transcriptKey ? watched.keys : undefined
  // A local clock update and the host may report the same completion back to back.
  const settled = useShallow(
    (keys: typeof seen) =>
      keys?.filter((key) => turnStatuses.completedByTurn[key]?.workedSeconds != null) ?? []
  )(seen)

  // A quiet turn has no bar to fold to: it fades out on its own.
  const folding = useShallow((keys: readonly string[]) => {
    if (keys.length === 0) {
      return keys
    }
    const { turns: quiet } = nativeChatSettledQuietTurns(
      { turnKeys, turnDiffs, openedPullRequests, turnStatuses, botChat },
      messages
    )
    return keys.filter((key) => !expanded.has(key) && !quiet.has(key))
  })(settled)

  // Hold visible turns open until the browser takes its snapshot. History opens already folded.
  const expandedTurnIds = useMemo(
    () => (folding.length > 0 ? new Set([...expanded, ...folding]) : expanded),
    [expanded, folding]
  )
  // Rows arriving during the snapshot must not restart the same transition.
  const onTurnsChanged = useEffectEvent((starting: string | undefined) => {
    // An earlier turn's host duration can arrive after the next one has started.
    const keys = seen?.filter((key) => !settled.includes(key) && turnKeys.includes(key)) ?? []
    if (starting !== undefined) {
      keys.push(starting)
    }
    const viewport = scrollRef.current
    const keep = folding.filter(
      (key) => reading || (viewport && hasOpenWork(viewport, key, liveTurnKey))
    )
    // A snapshot would freeze a quiet turn that is still fading out.
    const quietFading = viewport?.querySelector('.native-chat-quiet-turn-leave') != null
    // Leave the browser's text selection and a detached reader's viewport alone.
    animateTurnFold(reading || !folding.length || quietFading ? null : viewport, () => {
      for (const key of keep) {
        expandTurn(key)
      }
      setWatched((current) => (current === watched ? { transcriptKey, keys } : current))
    })
  })
  useLayoutEffect(() => {
    const starting = live !== undefined && !seen?.includes(live)
    const clearing = !seen && watched.keys.length > 0
    if (starting || clearing || settled.length > 0) {
      onTurnsChanged(starting ? live : undefined)
    }
  }, [live, seen, settled, watched.keys.length])

  // Keep the activity line in the old snapshot, including when the answer arrives with the duration.
  const holdingWork =
    !reading &&
    liveTurnKey !== undefined &&
    seen?.includes(liveTurnKey) === true &&
    !expanded.has(liveTurnKey) &&
    (folding.includes(liveTurnKey) || turnStatuses.active?.workedSeconds === null)
  return { expandedTurnIds, expandTurn, onToggleExpandedTurn, turnToggleRevision, holdingWork }
}
