// A chat's native cards: every surface built from its replies in order, with the person's edits
// saved on the chat's own host. Card blocks read their surfaces from here so every copy agrees.

import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import {
  orcaUiChatReplies,
  orcaUiChatSurfaces,
  sameOrcaUiChatReplies,
  type OrcaUiChatParseCache,
  type OrcaUiChatReply
} from '../../../../../../shared/native-chat/cards/orca-ui-chat-surfaces'
import type {
  OrcaUiSavedState,
  OrcaUiSurfaces
} from '../../../../../../shared/native-chat/cards/orca-ui-surface'
import type { OrcaUiObject } from '../../../../../../shared/native-chat/cards/orca-ui-data-model'
import { useNativeChatVisualOwner } from '../visuals/native-chat-visual-owner'
import { peekCachedNativeChatVisual } from '../visuals/native-chat-visual-read-client'
import { useNativeChatCardSavedStates } from './use-native-chat-card-saved-states'

export type NativeChatCards = {
  surfaces: OrcaUiSurfaces
  /** Saves an edit: the whole new data, and the pointers this edit wrote. */
  edit: (surfaceId: string, base: number, dataModel: OrcaUiObject, changed: string[]) => void
  /** A card file arrived from the host (the block on screen asked for it): rebuild with it. */
  fileArrived: () => void
}

export const NativeChatCardsContext = createContext<NativeChatCards | null>(null)

export function useNativeChatCards(): NativeChatCards | null {
  return useContext(NativeChatCardsContext)
}

/** The chat's card replies, as the same array while they don't change (streaming other text). */
function useCardReplies(messages: readonly NativeChatMessage[]): OrcaUiChatReply[] {
  const last = useRef<OrcaUiChatReply[]>([])
  return useMemo(() => {
    const next = orcaUiChatReplies(messages)
    if (!sameOrcaUiChatReplies(last.current, next)) {
      last.current = next
    }
    return last.current
  }, [messages])
}

/** Around a chat's own transcript; a subagent sheet or a group room draws cards without it. */
export function NativeChatCardsProvider({
  messages,
  children
}: {
  messages: readonly NativeChatMessage[]
  children: React.ReactNode
}): React.JSX.Element {
  const owner = useNativeChatVisualOwner()
  const sessionId = owner?.sessionId ?? null
  const replies = useCardReplies(messages)
  const hasCards = replies.length > 0
  // Edits made here, tagged with their chat so a transcript reused for another chat never shows them.
  const [local, setLocal] = useState<{
    sessionId: string | null
    states: ReadonlyMap<string, OrcaUiSavedState>
  }>({ sessionId, states: new Map() })
  const [fileRevision, setFileRevision] = useState(0)
  const cache = useRef<{ sessionId: string | null; parsed: OrcaUiChatParseCache }>({
    sessionId,
    parsed: new Map()
  })
  if (cache.current.sessionId !== sessionId) {
    cache.current = { sessionId, parsed: new Map() }
  }
  const files = useMemo(
    () =>
      // fileRevision: a file that arrived since makes the fold peek again.
      fileRevision >= 0 && owner
        ? (file: string) =>
            peekCachedNativeChatVisual({ target: owner.target, sessionId: owner.sessionId, file })
              ?.html
        : () => undefined,
    [fileRevision, owner]
  )
  const { surfaces, madeIn } = useMemo(
    () =>
      hasCards
        ? orcaUiChatSurfaces(replies, new Map(), files, cache.current.parsed)
        : { surfaces: new Map(), madeIn: new Map<string, string>() },
    [files, hasCards, replies]
  )
  const saved = useNativeChatCardSavedStates(owner, surfaces, madeIn)
  const localStates = local.sessionId === sessionId ? local.states : null
  const merged = useMemo(
    () => (localStates?.size ? new Map([...saved.states, ...localStates]) : saved.states),
    [localStates, saved.states]
  )
  // With saved edits, fold once more so they land at the agent message they were made on.
  const withEdits = useMemo(
    () =>
      merged.size === 0
        ? surfaces
        : orcaUiChatSurfaces(replies, merged, files, cache.current.parsed).surfaces,
    [files, merged, replies, surfaces]
  )
  const { write } = saved
  const edit = useCallback(
    (surfaceId: string, base: number, dataModel: OrcaUiObject, changed: string[]) => {
      setLocal((current) => ({
        sessionId,
        states: new Map(current.sessionId === sessionId ? current.states : []).set(surfaceId, {
          base,
          dataModel
        })
      }))
      write(surfaceId, base, dataModel, changed)
    },
    [sessionId, write]
  )
  const fileArrived = useCallback(() => setFileRevision((revision) => revision + 1), [])
  const value = useMemo<NativeChatCards>(
    () => ({ surfaces: withEdits, edit, fileArrived }),
    [edit, fileArrived, withEdits]
  )
  return <NativeChatCardsContext value={value}>{children}</NativeChatCardsContext>
}
