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

function animateTurnFold(viewport: HTMLElement | null, update: () => void, going = false): void {
  animateListFold(
    viewport,
    update,
    '[data-native-chat-scroll]',
    'data-native-chat-fold-key',
    going ? 'turn-goes' : undefined
  )
}

export function useNativeChatTurnFoldMotion({
  scrollRef,
  transcriptKey,
  isVisible,
  isWorking,
  liveTurnKey,
  turnKeys,
  turnStatuses,
  reading
}: {
  scrollRef: RefObject<HTMLDivElement | null>
  transcriptKey: string
  isVisible: boolean
  reading: boolean
} & Pick<
  NativeChatTranscriptSlotsInput,
  'liveTurnKey' | 'turnKeys' | 'turnStatuses' | 'isWorking'
>) {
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

  // Hold visible turns open until the browser takes its snapshot. History opens already folded.
  const expandedTurnIds = useMemo(
    () =>
      settled.some((key) => !expanded.has(key)) ? new Set([...expanded, ...settled]) : expanded,
    [expanded, settled]
  )
  // Rows arriving during the snapshot must not restart the same transition.
  const onTurnsChanged = useEffectEvent((starting: string | undefined) => {
    // An earlier turn's host duration can arrive after the next one has started.
    const keys = seen?.filter((key) => !settled.includes(key) && turnKeys.includes(key)) ?? []
    if (starting !== undefined) {
      keys.push(starting)
    }
    const viewport = scrollRef.current
    const folding = settled.filter((key) => !expanded.has(key))
    const keep = folding.filter(
      (key) => reading || (viewport && hasOpenWork(viewport, key, liveTurnKey))
    )
    // Leave the browser's text selection and a detached reader's viewport alone, unless rows go
    // and no selection is being dragged.
    const going = viewport?.querySelector('[data-native-chat-going]') != null
    const still = reading && (!going || viewport?.matches(':active') === true)
    const settle = () => {
      for (const key of keep) {
        expandTurn(key)
      }
      setWatched((current) => (current === watched ? { transcriptKey, keys } : current))
    }
    animateTurnFold(still || !folding.length ? null : viewport, settle, going)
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
    (settled.includes(liveTurnKey) || turnStatuses.active?.workedSeconds === null)
  return {
    expandedTurnIds,
    heldTurnKeys: settled,
    expandTurn,
    onToggleExpandedTurn,
    turnToggleRevision,
    holdingWork
  }
}
