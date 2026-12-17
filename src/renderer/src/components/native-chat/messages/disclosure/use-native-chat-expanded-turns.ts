import { useCallback, useMemo } from 'react'
import type { NativeChatExpandedTurnKeys } from '../../../../../../shared/native-chat/transcript/folding/native-chat-turn-fold'
import {
  KEPT_TRANSCRIPTS_PER_TAB,
  useNativeChatViewState
} from '../../pane/ownership/native-chat-view-memory'
import { chooseNativeChatExpanded } from './native-chat-expanded-keys'
import { useNativeChatTurnDetailsOpen } from './use-native-chat-turn-details-open'

const NO_TURN_CHOICES: ReadonlyMap<string, boolean> = new Map()

/** The reader's open/closed choice wins; the setting only decides turns the reader never touched. */
export function nativeChatExpandedTurnKeys(
  choices: ReadonlyMap<string, boolean>,
  openByDefault: boolean
): NativeChatExpandedTurnKeys {
  return { has: (turnKey) => choices.get(turnKey) ?? openByDefault }
}

export function toggleNativeChatTurn(
  choices: ReadonlyMap<string, boolean>,
  turnKey: string,
  openByDefault: boolean
): ReadonlyMap<string, boolean> {
  const open = !(choices.get(turnKey) ?? openByDefault)
  // Why: with turns open by default, dropping a folded turn's choice would reopen it.
  return chooseNativeChatExpanded(choices, turnKey, open, !openByDefault)
}

/** A transcript's turn choices, kept with its chat tab so a released view returns with them. */
export function useNativeChatExpandedTurns(
  transcriptKey: string
): [NativeChatExpandedTurnKeys, (turnKey: string) => void] {
  const openByDefault = useNativeChatTurnDetailsOpen()
  const [choices, setChoices] = useNativeChatViewState(
    `turn-choices:${transcriptKey}`,
    NO_TURN_CHOICES,
    KEPT_TRANSCRIPTS_PER_TAB
  )
  const expanded = useMemo(
    () => nativeChatExpandedTurnKeys(choices, openByDefault),
    [choices, openByDefault]
  )
  const toggle = useCallback(
    (turnKey: string) =>
      setChoices((current) => toggleNativeChatTurn(current, turnKey, openByDefault)),
    [openByDefault, setChoices]
  )
  return [expanded, toggle]
}
