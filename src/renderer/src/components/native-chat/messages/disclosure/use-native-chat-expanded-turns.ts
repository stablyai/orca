import { useCallback } from 'react'
import {
  KEPT_TRANSCRIPTS_PER_TAB,
  useNativeChatViewState
} from '../../pane/ownership/native-chat-view-memory'
import {
  reconcileNativeChatExpandedKey,
  toggleNativeChatExpandedKey,
  type NativeChatExpandedKeyAlias
} from './native-chat-expanded-keys'

const NO_EXPANDED_TURNS: ReadonlySet<string> = new Set()

/** A transcript's expanded turns, kept with its chat tab so a released view returns with them open. */
export function useNativeChatExpandedTurns(
  transcriptKey: string
): [
  ReadonlySet<string>,
  (turnKey: string, alias?: NativeChatExpandedKeyAlias) => void,
  (turnKey: string) => void,
  (from: string, to: string) => void
] {
  const [expanded, setExpanded] = useNativeChatViewState(
    `expanded-turns:${transcriptKey}`,
    NO_EXPANDED_TURNS,
    KEPT_TRANSCRIPTS_PER_TAB
  )
  const toggle = useCallback(
    (turnKey: string, alias?: NativeChatExpandedKeyAlias) =>
      setExpanded((current) => toggleNativeChatExpandedKey(current, turnKey, alias)),
    [setExpanded]
  )
  const expand = useCallback(
    (turnKey: string) =>
      setExpanded((current) =>
        current.has(turnKey) ? current : toggleNativeChatExpandedKey(current, turnKey)
      ),
    [setExpanded]
  )
  const reconcile = useCallback(
    (from: string, to: string) =>
      setExpanded((current) => reconcileNativeChatExpandedKey(current, from, to)),
    [setExpanded]
  )
  return [expanded, toggle, expand, reconcile]
}
