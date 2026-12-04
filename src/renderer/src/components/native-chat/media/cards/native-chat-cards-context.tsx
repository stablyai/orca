// A chat's native cards: every surface built from its replies in order, with the person's edits
// saved on the chat's own host. Card blocks read their surfaces from here so every copy agrees.

import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import {
  orcaUiChatSurfaces,
  type OrcaUiChatParseCache,
  type OrcaUiChatReply
} from '../../../../../../shared/native-chat/cards/orca-ui-chat-surfaces'
import type {
  OrcaUiSavedState,
  OrcaUiSurfaces
} from '../../../../../../shared/native-chat/cards/orca-ui-surface'
import type { OrcaUiObject } from '../../../../../../shared/native-chat/cards/orca-ui-data-model'
import { useNativeChatVisualOwner } from '../visuals/native-chat-visual-owner'
import { useNativeChatCardSavedStates } from './use-native-chat-card-saved-states'
import { useNativeChatCardFiles } from './use-native-chat-card-files'

export type NativeChatCards = {
  surfaces: OrcaUiSurfaces
  edit: (surfaceId: string, base: number, dataModel: OrcaUiObject) => void
  /** A card file's text once read; asks the host the first time. */
  file: (name: string) => string | null | undefined
}

export const NativeChatCardsContext = createContext<NativeChatCards | null>(null)

export function useNativeChatCards(): NativeChatCards | null {
  return useContext(NativeChatCardsContext)
}

function repliesOf(messages: readonly NativeChatMessage[]): OrcaUiChatReply[] {
  return messages.flatMap((message) => {
    if (message.role !== 'assistant') {
      return []
    }
    const text = message.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
    return text.length > 0
      ? [{ id: message.id, text: text.join('\n\n'), final: message.state !== 'running' }]
      : []
  })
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
  const replies = useMemo(() => repliesOf(messages), [messages])
  const hasCards = replies.some((reply) => reply.text.includes('orca-ui'))
  const saved = useNativeChatCardSavedStates(hasCards ? owner : null)
  const files = useNativeChatCardFiles(hasCards ? owner : null)
  const [local, setLocal] = useState<ReadonlyMap<string, OrcaUiSavedState>>(new Map())
  const cache = useRef<OrcaUiChatParseCache>(new Map())
  const merged = useMemo(
    () => (local.size === 0 ? saved.states : new Map([...saved.states, ...local])),
    [local, saved.states]
  )
  const { surfaces, madeIn } = useMemo(
    () =>
      hasCards
        ? orcaUiChatSurfaces(replies, merged, files.read, cache.current)
        : { surfaces: new Map(), madeIn: new Map<string, string>() },
    [files.read, hasCards, merged, replies]
  )
  const { write } = saved
  const edit = useCallback(
    (surfaceId: string, base: number, dataModel: OrcaUiObject) => {
      setLocal((current) => new Map(current).set(surfaceId, { base, dataModel }))
      const itemId = madeIn.get(surfaceId)
      if (itemId) {
        write(surfaceId, itemId, base, dataModel)
      }
    },
    [madeIn, write]
  )
  const value = useMemo<NativeChatCards>(
    () => ({ surfaces, edit, file: files.read }),
    [edit, files.read, surfaces]
  )
  return <NativeChatCardsContext value={value}>{children}</NativeChatCardsContext>
}
