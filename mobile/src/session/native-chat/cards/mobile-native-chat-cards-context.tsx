// The phone chat's native cards: every surface built from the chat's replies in order, the
// person's edits saved on the chat's host (when it can), and card files read like visuals.

import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react'
import type { NativeChatMessage } from '../../../../../src/shared/native-chat/native-chat-types'
import {
  orcaUiChatReplies,
  orcaUiChatSurfaces,
  sameOrcaUiChatReplies,
  type OrcaUiChatParseCache,
  type OrcaUiChatReply
} from '../../../../../src/shared/native-chat/cards/orca-ui-chat-surfaces'
import {
  orcaUiMergeEdits,
  type OrcaUiSavedState,
  type OrcaUiSurfaces
} from '../../../../../src/shared/native-chat/cards/orca-ui-surface'
import type { OrcaUiJson } from '../../../../../src/shared/native-chat/cards/orca-ui-data-model'
import {
  cachedMobileNativeChatVisual,
  type MobileNativeChatVisualSource
} from '../visual/mobile-native-chat-visual-read'
import { useMobileNativeChatCardSavedStates } from './mobile-native-chat-card-saved-states'
import { MobileNativeChatVisualContext } from '../visual/mobile-native-chat-visual-context'
import { useMobileNativeChatVisualRenderer } from '../visual/MobileNativeChatVisual'
import { MobileMarkdownOrcaUiContext } from '../../../components/markdown/blocks/mobile-markdown-orca-ui'
import {
  MobileNativeChatCardBlock,
  MobileNativeChatCardFileBlock
} from './MobileNativeChatCardBlock'

export type MobileNativeChatCards = {
  surfaces: OrcaUiSurfaces
  edit: (surfaceId: string, base: number, patch: Record<string, OrcaUiJson>) => void
  fileArrived: () => void
}

export const MobileNativeChatCardsContext = createContext<MobileNativeChatCards | null>(null)

/** Where a card file is read from: the chat's host and session (null outside a chat). */
export const MobileNativeChatCardFileSourceContext =
  createContext<MobileNativeChatVisualSource | null>(null)

export function useMobileNativeChatCards(): MobileNativeChatCards | null {
  return useContext(MobileNativeChatCardsContext)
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

const renderers = {
  inline: (source: string, final: boolean) => (
    <MobileNativeChatCardBlock source={source} final={final} />
  ),
  file: (file: string) => <MobileNativeChatCardFileBlock file={file} />
}

/** Around the chat: its visuals, and the cards its replies draw. */
export function MobileNativeChatMedia({
  source,
  messages,
  children
}: {
  source: MobileNativeChatVisualSource | null
  messages: readonly NativeChatMessage[]
  children: React.ReactNode
}): React.JSX.Element {
  const visuals = useMobileNativeChatVisualRenderer(source)
  const replies = useCardReplies(messages)
  const hasCards = replies.length > 0
  const sessionKey = source ? source.sessionId : null
  // Edits made here, keyed by the reply that made the card: a view reused for another chat (whose
  // cards are other replies) never shows them.
  const [local, setLocal] = useState<ReadonlyMap<string, OrcaUiSavedState>>(new Map())
  const [fileRevision, setFileRevision] = useState(0)
  const cache = useRef<{ key: string | null; parsed: OrcaUiChatParseCache }>({
    key: sessionKey,
    parsed: new Map()
  })
  if (cache.current.key !== sessionKey) {
    cache.current = { key: sessionKey, parsed: new Map() }
  }
  const files = useMemo(
    () =>
      fileRevision >= 0 && source
        ? (file: string) => cachedMobileNativeChatVisual(source, file)?.html
        : () => undefined,
    [fileRevision, source]
  )
  const { surfaces, madeIn } = useMemo(
    () =>
      hasCards
        ? orcaUiChatSurfaces(replies, new Map(), files, cache.current.parsed)
        : { surfaces: new Map(), madeIn: new Map<string, string>() },
    [files, hasCards, replies]
  )
  const saved = useMobileNativeChatCardSavedStates(hasCards ? source : null, surfaces, madeIn)
  const merged = useMemo(() => {
    if (local.size === 0) {
      return saved.states
    }
    const next = new Map(saved.states)
    for (const [surfaceId, replyId] of madeIn) {
      const edits = local.get(`${replyId}\u0000${surfaceId}`)
      if (edits) {
        next.set(surfaceId, orcaUiMergeEdits(next.get(surfaceId), edits.base, edits.patches))
      }
    }
    return next
  }, [local, madeIn, saved.states])
  const withEdits = useMemo(
    () =>
      merged.size === 0
        ? surfaces
        : orcaUiChatSurfaces(replies, merged, files, cache.current.parsed).surfaces,
    [files, merged, replies, surfaces]
  )
  const { write } = saved
  const edit = useCallback(
    (surfaceId: string, base: number, patch: Record<string, OrcaUiJson>) => {
      const key = `${madeIn.get(surfaceId) ?? ''}\u0000${surfaceId}`
      setLocal((current) =>
        new Map(current).set(key, orcaUiMergeEdits(current.get(key), base, patch))
      )
      write(surfaceId, base, patch)
    },
    [madeIn, write]
  )
  const fileArrived = useCallback(() => setFileRevision((revision) => revision + 1), [])
  const cards = useMemo(
    () => ({ surfaces: withEdits, edit, fileArrived }),
    [edit, fileArrived, withEdits]
  )
  return (
    <MobileNativeChatVisualContext.Provider value={visuals}>
      <MobileNativeChatCardsContext value={cards}>
        <MobileNativeChatCardFileSourceContext value={source}>
          <MobileMarkdownOrcaUiContext value={renderers}>{children}</MobileMarkdownOrcaUiContext>
        </MobileNativeChatCardFileSourceContext>
      </MobileNativeChatCardsContext>
    </MobileNativeChatVisualContext.Provider>
  )
}
