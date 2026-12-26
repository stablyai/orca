import { useCallback, useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  KEPT_TRANSCRIPTS_PER_TAB,
  useNativeChatViewState
} from '../../pane/ownership/native-chat-view-memory'
import { chooseNativeChatExpanded } from './native-chat-expanded-keys'
import type { NativeChatTurnStatus } from '../../../../../../shared/native-chat/transcript/turns/native-chat-turn-status'

const NO_TURN_CHOICES: ReadonlyMap<string, boolean> = new Map()

/** A transcript's expanded turns, with the reader's choices kept with its chat tab so a released view
 *  returns with them. With the keep-expanded setting on, finished turns the reader did not close are open. */
export function useNativeChatExpandedTurns(
  transcriptKey: string,
  completed: Readonly<Record<string, NativeChatTurnStatus>>
): [ReadonlySet<string>, (turnKey: string) => void, (turnKey: string | undefined) => boolean] {
  const expandByDefault = useAppStoreKey(
    'settings',
    (settings) => settings?.nativeChatExpandFinishedTurns === true
  )
  const [choices, setChoices] = useNativeChatViewState(
    `expanded-turns:${transcriptKey}`,
    NO_TURN_CHOICES,
    KEPT_TRANSCRIPTS_PER_TAB
  )
  const expanded = useMemo(() => {
    const keys = new Set<string>()
    if (expandByDefault) {
      for (const [key, status] of Object.entries(completed)) {
        if (status.workedSeconds != null && choices.get(key) !== false) {
          keys.add(key)
        }
      }
    }
    for (const [key, open] of choices) {
      if (open) {
        keys.add(key)
      }
    }
    return keys
  }, [choices, completed, expandByDefault])
  const toggle = useCallback(
    (turnKey: string) =>
      setChoices((current) => {
        const open =
          current.get(turnKey) ?? (expandByDefault && completed[turnKey]?.workedSeconds != null)
        return chooseNativeChatExpanded(current, turnKey, !open)
      }),
    [completed, expandByDefault, setChoices]
  )
  const expand = useCallback(
    (turnKey: string | undefined) => {
      if (turnKey === undefined) {
        return false
      }
      setChoices((current) => chooseNativeChatExpanded(current, turnKey, true))
      return true
    },
    [setChoices]
  )
  return [expanded, toggle, expand]
}
