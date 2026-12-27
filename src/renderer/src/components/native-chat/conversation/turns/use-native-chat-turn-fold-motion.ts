import { useCallback, useLayoutEffect, useMemo, useReducer, useState, type RefObject } from 'react'
import { animateListFold } from '@/components/ui/list-fold-transition'
import { useNativeChatExpandedTurns } from '../../messages/disclosure/use-native-chat-expanded-turns'
import type { NativeChatTranscriptSlotsInput } from '../slots/native-chat-transcript-input'

// Open thoughts and tool results may still be following the end.
const OPEN_WORK =
  '[data-native-chat-turn-activity][data-state="open"], ' +
  '[data-native-chat-working-row] [aria-expanded="true"]:not([data-native-chat-turn-status])'

function animateTurnFold(viewport: HTMLElement | null, update: () => void): void {
  animateListFold(viewport, update, '[data-native-chat-scroll]', 'data-native-chat-row-key')
}

export function useNativeChatTurnFoldMotion({
  scrollRef,
  transcriptKey,
  isVisible,
  isWorking,
  liveTurnKey,
  turnStatuses,
  reading
}: {
  scrollRef: RefObject<HTMLDivElement | null>
  transcriptKey: string
  isVisible: boolean
  reading: boolean
} & Pick<NativeChatTranscriptSlotsInput, 'liveTurnKey' | 'turnStatuses' | 'isWorking'>) {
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
  const active = useMemo(
    () => (live === undefined ? undefined : { transcriptKey, key: live }),
    [live, transcriptKey]
  )
  const [watched, setWatched] = useState(active)
  const seen = isVisible && watched?.transcriptKey === transcriptKey ? watched.key : undefined
  const settled =
    seen !== undefined && turnStatuses.completedByTurn[seen]?.workedSeconds != null
      ? seen
      : undefined

  // Hold the last visible turn open until the browser takes its snapshot. History opens already folded.
  const expandedTurnIds = useMemo(
    () =>
      settled === undefined || expanded.has(settled) ? expanded : new Set([...expanded, settled]),
    [expanded, settled]
  )
  useLayoutEffect(() => {
    if (settled !== undefined && !expanded.has(settled)) {
      const viewport = scrollRef.current
      const keepOpen = reading || viewport?.querySelector(OPEN_WORK) != null
      // Leave the browser's text selection and a detached reader's viewport alone.
      animateTurnFold(reading ? null : viewport, () => {
        if (keepOpen) {
          expandTurn(settled)
        }
        setWatched((current) => (current === watched ? active : current))
      })
      return
    }
    // A host duration can arrive after the running clock disappears.
    if (active || settled !== undefined || !isVisible || watched?.transcriptKey !== transcriptKey) {
      setWatched(active)
    }
  }, [active, reading, expanded, expandTurn, isVisible, scrollRef, settled, transcriptKey, watched])

  // Keep the activity line in the old snapshot, including when the answer arrives with the duration.
  const holdingWork =
    !reading &&
    seen !== undefined &&
    !expanded.has(seen) &&
    (settled !== undefined || (seen === liveTurnKey && turnStatuses.active?.workedSeconds === null))
  return { expandedTurnIds, expandTurn, onToggleExpandedTurn, turnToggleRevision, holdingWork }
}
