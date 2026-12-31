import { useCallback } from 'react'
import {
  KEPT_TRANSCRIPTS_PER_TAB,
  useNativeChatViewState
} from '../../pane/ownership/native-chat-view-memory'
import { toggleNativeChatExpandedKey } from './native-chat-expanded-keys'

const NO_EXPANDED_TURNS: ReadonlySet<string> = new Set()

/** A transcript's expanded turns, kept with its chat tab so a released view returns with them open. */
export function useNativeChatExpandedTurns(
  transcriptKey: string
): [ReadonlySet<string>, (turnKey: string) => void, (turnKey: string) => void, () => void] {
  const [expanded, setExpanded] = useNativeChatViewState(
    `expanded-turns:${transcriptKey}`,
    NO_EXPANDED_TURNS,
    KEPT_TRANSCRIPTS_PER_TAB
  )
  const toggle = useCallback(
    (turnKey: string) => setExpanded((current) => toggleNativeChatExpandedKey(current, turnKey)),
    [setExpanded]
  )
  const expand = useCallback(
    (turnKey: string) =>
      setExpanded((current) =>
        current.has(turnKey) ? current : toggleNativeChatExpandedKey(current, turnKey)
      ),
    [setExpanded]
  )
  const collapse = useCallback(() => setExpanded(NO_EXPANDED_TURNS), [setExpanded])
  return [expanded, toggle, expand, collapse]
}
