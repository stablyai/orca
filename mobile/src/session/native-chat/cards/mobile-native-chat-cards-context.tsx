// The phone chat's native cards: every surface built from the chat's replies in order, the
// person's edits saved on the chat's host (when it can), and card files read like visuals.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { NativeChatMessage } from '../../../../../src/shared/native-chat/native-chat-types'
import type { AgentSessionReadCardStatesResult } from '../../../../../src/shared/rpc-contract/structured-agent-session/agent-session-card-state-params'
import type { OrcaUiComponent } from '../../../../../src/shared/native-chat/cards/orca-ui-catalog'
import type { OrcaUiScope } from '../../../../../src/shared/native-chat/cards/orca-ui-resolve'
import {
  createOrcaUiChatCardHooks,
  type OrcaUiCardHost,
  type OrcaUiChatCards,
  type OrcaUiSurfaceRender
} from '../../../../../src/shared/native-chat/cards/use-orca-ui-chat-cards'
import {
  cachedMobileNativeChatVisual,
  readMobileNativeChatVisual,
  type MobileNativeChatVisualSource
} from '../visual/mobile-native-chat-visual-read'
import { callAgentSession } from '../agent-session/mobile-structured-agent-session-rpc'
import { RpcRefusedError } from '../../../transport/rpc/rpc-refused-error'
import { MobileNativeChatVisualContext } from '../visual/mobile-native-chat-visual-context'
import { useMobileNativeChatVisualRenderer } from '../visual/MobileNativeChatVisual'
import { MobileMarkdownOrcaUiContext } from '../../../components/markdown/blocks/mobile-markdown-orca-ui'
import {
  MobileNativeChatCardBlock,
  MobileNativeChatCardFileBlock
} from './MobileNativeChatCardBlock'

export const { useOrcaUiChatCards, useOrcaUiSurfaceRender, useOrcaUiCardFile } =
  createOrcaUiChatCardHooks({ useCallback, useEffect, useMemo, useRef, useState })

type MobileNativeChatCards = OrcaUiChatCards & { host: OrcaUiCardHost | null }

const MobileNativeChatCardsContext = createContext<MobileNativeChatCards | null>(null)

export function useMobileNativeChatCards(): MobileNativeChatCards | null {
  return useContext(MobileNativeChatCardsContext)
}

export type MobileNativeChatCardRender = OrcaUiSurfaceRender
export type MobileNativeChatCardNodeProps = { component: OrcaUiComponent; scope: OrcaUiScope }

export const MobileNativeChatCardRenderContext = createContext<MobileNativeChatCardRender | null>(
  null
)

export function useMobileNativeChatCardRender(): MobileNativeChatCardRender {
  const render = useContext(MobileNativeChatCardRenderContext)
  if (!render) {
    throw new Error('A card component rendered outside its surface')
  }
  return render
}

/** A refusal means an older host (or relay) that doesn't keep edits. */
function cardHost(source: MobileNativeChatVisualSource): OrcaUiCardHost {
  return {
    peekFile: (file) => cachedMobileNativeChatVisual(source, file)?.html,
    readFile: (file) =>
      readMobileNativeChatVisual(source, file).then((read) =>
        read.kind === 'ready' ? read.html : null
      ),
    readStates: (surfaceIds) =>
      callAgentSession<AgentSessionReadCardStatesResult>(
        source.client,
        'agentSession.readCardStates',
        { sessionId: source.sessionId, surfaceIds }
      ).catch((error: unknown) => {
        if (error instanceof RpcRefusedError) {
          return null
        }
        throw error
      }),
    writeState: (edit) =>
      callAgentSession(source.client, 'agentSession.writeCardState', {
        sessionId: source.sessionId,
        ...edit
      })
  }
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
  const host = useMemo(() => (source ? cardHost(source) : null), [source])
  const cards = useOrcaUiChatCards(messages, source?.sessionId ?? null, host)
  const value = useMemo(() => ({ ...cards, host }), [cards, host])
  return (
    <MobileNativeChatVisualContext.Provider value={visuals}>
      <MobileNativeChatCardsContext value={value}>
        <MobileMarkdownOrcaUiContext value={renderers}>{children}</MobileMarkdownOrcaUiContext>
      </MobileNativeChatCardsContext>
    </MobileNativeChatVisualContext.Provider>
  )
}
