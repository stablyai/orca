import { useCallback } from 'react'
import {
  KEPT_TRANSCRIPTS_PER_TAB,
  useNativeChatViewState
} from '../../pane/ownership/native-chat-view-memory'
import {
  openNativeChatExpandedKeys,
  toggleNativeChatExpandedKey
} from './native-chat-expanded-keys'

const NO_EXPANDED_TURNS: ReadonlySet<string> = new Set()

/** A transcript's expanded turns, kept with its chat tab so a released view returns with them open;
 *  with a toggle, and an open for several turns at once under the same cap. */
export function useNativeChatExpandedTurns(
  transcriptKey: string
): [ReadonlySet<string>, (turnKey: string) => void, (turnKeys: ReadonlySet<string>) => void] {
  const [expanded, setExpanded] = useNativeChatViewState(
    `expanded-turns:${transcriptKey}`,
    NO_EXPANDED_TURNS,
    KEPT_TRANSCRIPTS_PER_TAB
  )
  const toggle = useCallback(
    (turnKey: string) => setExpanded((current) => toggleNativeChatExpandedKey(current, turnKey)),
    [setExpanded]
  )
  const open = useCallback(
    (turnKeys: ReadonlySet<string>) =>
      setExpanded((current) => openNativeChatExpandedKeys(current, turnKeys)),
    [setExpanded]
  )
  return [expanded, toggle, open]
}
