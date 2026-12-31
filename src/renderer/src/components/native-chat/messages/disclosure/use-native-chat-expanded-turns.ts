import { useCallback } from 'react'
import {
  KEPT_TRANSCRIPTS_PER_TAB,
  useNativeChatViewState
} from '../../pane/ownership/native-chat-view-memory'
import {
  reconcileNativeChatExpandedKeys,
  toggleNativeChatExpandedKey,
  type NativeChatExpandedKeyAlias
} from './native-chat-expanded-keys'

const NO_EXPANDED_TURNS: ReadonlySet<string> = new Set()

/** A transcript's expanded turns, kept with its chat tab so a released view returns with them open. */
export function useNativeChatExpandedTurns(
  transcriptKey: string
): [
  ReadonlySet<string>,
  (turnKey: string, aliases?: readonly NativeChatExpandedKeyAlias[]) => void,
  (turnKey: string) => void,
  (aliases: readonly NativeChatExpandedKeyAlias[]) => void
] {
  const [expanded, setExpanded] = useNativeChatViewState(
    `expanded-turns:${transcriptKey}`,
    NO_EXPANDED_TURNS,
    KEPT_TRANSCRIPTS_PER_TAB
  )
  const toggle = useCallback(
    (turnKey: string, aliases?: readonly NativeChatExpandedKeyAlias[]) =>
      setExpanded((current) => toggleNativeChatExpandedKey(current, turnKey, aliases)),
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
    (aliases: readonly NativeChatExpandedKeyAlias[]) =>
      setExpanded((current) => reconcileNativeChatExpandedKeys(current, aliases)),
    [setExpanded]
  )
  return [expanded, toggle, expand, reconcile]
}
