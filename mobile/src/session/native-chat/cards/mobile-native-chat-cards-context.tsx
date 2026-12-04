// The phone chat's native cards: every surface built from the chat's replies in order, the
// person's edits saved on the chat's host (when it can), and card files read like visuals.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { NativeChatMessage } from '../../../../../src/shared/native-chat/native-chat-types'
import {
  orcaUiChatSurfaces,
  orcaUiSavedStates,
  type OrcaUiChatParseCache,
  type OrcaUiChatReply
} from '../../../../../src/shared/native-chat/cards/orca-ui-chat-surfaces'
import type {
  OrcaUiSavedState,
  OrcaUiSurfaces
} from '../../../../../src/shared/native-chat/cards/orca-ui-surface'
import type { OrcaUiObject } from '../../../../../src/shared/native-chat/cards/orca-ui-data-model'
import type { AgentSessionReadCardStatesResult } from '../../../../../src/shared/rpc-contract/structured-agent-session/agent-session-card-state-params'
import { callAgentSession } from '../agent-session/mobile-structured-agent-session-rpc'
import {
  readMobileNativeChatVisual,
  type MobileNativeChatVisualSource
} from '../visual/mobile-native-chat-visual-read'
import { MobileNativeChatVisualContext } from '../visual/mobile-native-chat-visual-context'
import { useMobileNativeChatVisualRenderer } from '../visual/MobileNativeChatVisual'
import { MobileMarkdownOrcaUiContext } from '../../../components/markdown/blocks/mobile-markdown-orca-ui'
import {
  MobileNativeChatCardBlock,
  MobileNativeChatCardFileBlock
} from './MobileNativeChatCardBlock'

export type MobileNativeChatCards = {
  surfaces: OrcaUiSurfaces
  edit: (surfaceId: string, base: number, dataModel: OrcaUiObject) => void
  file: (name: string) => string | null | undefined
}

export const MobileNativeChatCardsContext = createContext<MobileNativeChatCards | null>(null)

export function useMobileNativeChatCards(): MobileNativeChatCards | null {
  return useContext(MobileNativeChatCardsContext)
}

const WRITE_DELAY_MS = 400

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

/** Saved edits: read once per chat; a host that refuses the read (older) keeps edits on screen. */
function useSavedStates(source: MobileNativeChatVisualSource | null) {
  const [states, setStates] = useState<ReadonlyMap<string, OrcaUiSavedState>>(new Map())
  const [saves, setSaves] = useState(false)
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  useEffect(() => {
    setStates(new Map())
    setSaves(false)
    if (!source) {
      return
    }
    let live = true
    callAgentSession<AgentSessionReadCardStatesResult>(
      source.client,
      'agentSession.readCardStates',
      {
        sessionId: source.sessionId
      }
    )
      .then((result) => {
        if (live && result?.ok) {
          setSaves(true)
          setStates(
            orcaUiSavedStates(
              result.states as { surfaceId: string; base: number; dataModel: OrcaUiObject }[]
            )
          )
        }
      })
      .catch(() => undefined)
    const pending = timers.current
    return () => {
      live = false
      for (const timer of pending.values()) {
        clearTimeout(timer)
      }
      pending.clear()
    }
  }, [source])
  const write = useCallback(
    (surfaceId: string, itemId: string, base: number, dataModel: OrcaUiObject) => {
      if (!source || !saves) {
        return
      }
      clearTimeout(timers.current.get(surfaceId))
      timers.current.set(
        surfaceId,
        setTimeout(() => {
          timers.current.delete(surfaceId)
          void callAgentSession(source.client, 'agentSession.writeCardState', {
            sessionId: source.sessionId,
            surfaceId,
            itemId,
            base,
            dataModel
          }).catch(() => undefined)
        }, WRITE_DELAY_MS)
      )
    },
    [saves, source]
  )
  return { states, write }
}

function useCardFiles(source: MobileNativeChatVisualSource | null) {
  const [contents, setContents] = useState<ReadonlyMap<string, string | null>>(new Map())
  const asked = useRef(new Set<string>())
  useEffect(() => {
    asked.current = new Set()
    setContents(new Map())
  }, [source])
  return useCallback(
    (file: string): string | null | undefined => {
      if (contents.has(file)) {
        return contents.get(file)
      }
      if (source && !asked.current.has(file)) {
        asked.current.add(file)
        void readMobileNativeChatVisual(source, file).then((read) =>
          setContents((map) => new Map(map).set(file, read.kind === 'ready' ? read.html : null))
        )
      }
      return source ? undefined : null
    },
    [contents, source]
  )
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
  const replies = useMemo(() => repliesOf(messages), [messages])
  const hasCards = replies.some((reply) => reply.text.includes('orca-ui'))
  const saved = useSavedStates(hasCards ? source : null)
  const file = useCardFiles(hasCards ? source : null)
  const [local, setLocal] = useState<ReadonlyMap<string, OrcaUiSavedState>>(new Map())
  const cache = useRef<OrcaUiChatParseCache>(new Map())
  const merged = useMemo(
    () => (local.size === 0 ? saved.states : new Map([...saved.states, ...local])),
    [local, saved.states]
  )
  const { surfaces, madeIn } = useMemo(
    () =>
      hasCards
        ? orcaUiChatSurfaces(replies, merged, file, cache.current)
        : { surfaces: new Map(), madeIn: new Map<string, string>() },
    [file, hasCards, merged, replies]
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
  const cards = useMemo(() => ({ surfaces, edit, file }), [edit, file, surfaces])
  return (
    <MobileNativeChatVisualContext.Provider value={visuals}>
      <MobileNativeChatCardsContext value={cards}>
        <MobileMarkdownOrcaUiContext value={renderers}>{children}</MobileMarkdownOrcaUiContext>
      </MobileNativeChatCardsContext>
    </MobileNativeChatVisualContext.Provider>
  )
}
