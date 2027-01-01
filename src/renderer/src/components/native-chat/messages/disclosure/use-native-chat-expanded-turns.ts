import { useCallback, useMemo } from 'react'
import {
  KEPT_TRANSCRIPTS_PER_TAB,
  useNativeChatViewState
} from '../../pane/ownership/native-chat-view-memory'
import {
  toggleNativeChatExpandedKey,
  type NativeChatExpandedTurns,
  type NativeChatFoldTarget
} from './native-chat-expanded-keys'

const NO_EXPANDED_TURNS: NativeChatExpandedTurns = new Map()

/** A transcript's expanded turns, kept with its chat tab so a released view returns with them open. */
export function useNativeChatExpandedTurns(transcriptKey: string) {
  const [expandedSections, setExpanded] = useNativeChatViewState(
    `expanded-turns:${transcriptKey}`,
    NO_EXPANDED_TURNS,
    KEPT_TRANSCRIPTS_PER_TAB
  )
  const expanded = useMemo(
    () =>
      new Set(
        Array.from(expandedSections)
          .filter(([, value]) => value === 'all')
          .map(([key]) => key)
      ),
    [expandedSections]
  )
  const toggle = useCallback(
    (turnKey: string, section?: NativeChatFoldTarget) =>
      setExpanded((current) => toggleNativeChatExpandedKey(current, turnKey, section)),
    [setExpanded]
  )
  const expandTurn = useCallback(
    (turnKey: string) =>
      setExpanded((current) =>
        current.get(turnKey) === 'all' ? current : toggleNativeChatExpandedKey(current, turnKey)
      ),
    [setExpanded]
  )
  return { expanded, expandedSections, toggle, expandTurn }
}
