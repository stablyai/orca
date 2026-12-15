import { useCallback, useMemo } from 'react'
import type { NativeChatExpandedTurnKeys } from '../../../../../../shared/native-chat/transcript/folding/native-chat-turn-fold'
import {
  KEPT_TRANSCRIPTS_PER_TAB,
  useNativeChatViewState
} from '../../pane/ownership/native-chat-view-memory'
import { toggleNativeChatExpandedKey } from './native-chat-expanded-keys'
import { useNativeChatTurnDetailsOpen } from './use-native-chat-turn-details-open'

const NO_TOGGLED_TURNS: ReadonlySet<string> = new Set()

/** A transcript's expanded turns, kept with its chat tab so a released view returns with them open. */
export function useNativeChatExpandedTurns(
  transcriptKey: string
): [NativeChatExpandedTurnKeys, (turnKey: string) => void] {
  const openByDefault = useNativeChatTurnDetailsOpen()
  // Why: the reader's toggles, which open folded turns by default and fold open ones when turns start expanded.
  const [toggled, setToggled] = useNativeChatViewState(
    `expanded-turns:${transcriptKey}`,
    NO_TOGGLED_TURNS,
    KEPT_TRANSCRIPTS_PER_TAB
  )
  const expanded = useMemo<NativeChatExpandedTurnKeys>(
    () => (openByDefault ? { has: (turnKey) => !toggled.has(turnKey) } : toggled),
    [openByDefault, toggled]
  )
  const toggle = useCallback(
    (turnKey: string) =>
      // Why: with turns open by default the set holds folded turns; evicting one would reopen it.
      setToggled((current) => toggleNativeChatExpandedKey(current, turnKey, !openByDefault)),
    [openByDefault, setToggled]
  )
  return [expanded, toggle]
}
