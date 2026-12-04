import { useCallback } from 'react'
import {
  KEPT_TRANSCRIPTS_PER_TAB,
  useNativeChatViewState
} from '../../pane/ownership/native-chat-view-memory'
import { toggleNativeChatExpandedKey } from './native-chat-expanded-keys'

const NO_EXPANDED_TURNS: ReadonlySet<string> = new Set()

type ExpandedTurnsUpdate = (update: (current: ReadonlySet<string>) => ReadonlySet<string>) => void

/** A transcript's expanded turns, kept with its chat tab so a released view returns with them open;
 *  with a toggle, and an update for turns opened on the reader's behalf. */
export function useNativeChatExpandedTurns(
  transcriptKey: string
): [ReadonlySet<string>, (turnKey: string) => void, ExpandedTurnsUpdate] {
  const [expanded, setExpanded] = useNativeChatViewState(
    `expanded-turns:${transcriptKey}`,
    NO_EXPANDED_TURNS,
    KEPT_TRANSCRIPTS_PER_TAB
  )
  const toggle = useCallback(
    (turnKey: string) => setExpanded((current) => toggleNativeChatExpandedKey(current, turnKey)),
    [setExpanded]
  )
  return [expanded, toggle, setExpanded]
}
