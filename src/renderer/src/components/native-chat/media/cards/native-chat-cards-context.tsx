// A chat's native cards: every surface built from its replies in order, with the person's edits
// saved on the chat's own host. Card blocks read their surfaces from here so every copy agrees.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { structuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import { AGENT_SESSION_CARDS_RUNTIME_CAPABILITY } from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { AgentSessionReadCardStatesResult } from '../../../../../../shared/rpc-contract/structured-agent-session/agent-session-card-state-params'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { OrcaUiComponent } from '../../../../../../shared/native-chat/cards/orca-ui-catalog'
import type { OrcaUiScope } from '../../../../../../shared/native-chat/cards/orca-ui-resolve'
import {
  createOrcaUiChatCardHooks,
  type OrcaUiCardHost,
  type OrcaUiChatCards,
  type OrcaUiSurfaceRender
} from '../../../../../../shared/native-chat/cards/use-orca-ui-chat-cards'
import { useNativeChatVisualOwner } from '../visuals/native-chat-visual-owner'
import {
  peekCachedNativeChatVisual,
  readNativeChatVisual
} from '../visuals/native-chat-visual-read-client'

export const { useOrcaUiChatCards, useOrcaUiSurfaceRender, useOrcaUiCardFile } =
  createOrcaUiChatCardHooks({ useCallback, useEffect, useMemo, useRef, useState })

export const NativeChatCardsContext = createContext<OrcaUiChatCards | null>(null)

export function useNativeChatCards(): OrcaUiChatCards | null {
  return useContext(NativeChatCardsContext)
}

export type NativeChatCardRender = OrcaUiSurfaceRender<React.MouseEvent<HTMLElement>>
export type NativeChatCardNodeProps = { component: OrcaUiComponent; scope: OrcaUiScope }

export const NativeChatCardRenderContext = createContext<NativeChatCardRender | null>(null)

export function useNativeChatCardRender(): NativeChatCardRender {
  const render = useContext(NativeChatCardRenderContext)
  if (!render) {
    throw new Error('A card component rendered outside its surface')
  }
  return render
}

/** The chat's card files and saved edits on its host; null outside a structured chat's transcript.
 *  A host without the cards capability keeps edits on this screen only. */
export function useNativeChatCardHost(): OrcaUiCardHost | null {
  const owner = useNativeChatVisualOwner()
  return useMemo(() => (owner ? nativeChatCardHost(owner.target, owner.sessionId) : null), [owner])
}

// Outside the hook: the capability answer is cached per chat and asked again while unknown.
function nativeChatCardHost(target: RuntimeClientTarget, sessionId: string): OrcaUiCardHost {
  let capability: ReturnType<typeof structuredAgentSessionHostCapabilityState> | null = null
  const supported = async (): Promise<boolean> => {
    if (capability === null) {
      capability = structuredAgentSessionHostCapabilityState(
        target,
        AGENT_SESSION_CARDS_RUNTIME_CAPABILITY
      )
    }
    const state = await capability
    if (state === 'unknown') {
      // Why: an unanswered probe isn't a no; throwing makes the reader ask again shortly.
      capability = null
      throw new Error('Card state support is not known yet')
    }
    return state === 'supported'
  }
  return {
    peekFile: (file) => peekCachedNativeChatVisual({ target, sessionId, file })?.html,
    readFile: (file) =>
      readNativeChatVisual({ target, sessionId, file }).then((outcome) =>
        outcome.ok ? outcome.document.html : null
      ),
    readStates: async (surfaceIds) =>
      (await supported())
        ? callRuntimeRpc<AgentSessionReadCardStatesResult>(target, 'agentSession.readCardStates', {
            sessionId,
            surfaceIds
          })
        : null,
    writeState: (edit) =>
      callRuntimeRpc(target, 'agentSession.writeCardState', { sessionId, ...edit })
  }
}

/** Around a chat's own transcript; a subagent sheet or a group room draws cards without it. */
export function NativeChatCardsProvider({
  messages,
  children
}: {
  messages: readonly NativeChatMessage[]
  children: React.ReactNode
}): React.JSX.Element {
  const host = useNativeChatCardHost()
  const sessionId = useNativeChatVisualOwner()?.sessionId ?? null
  const cards = useOrcaUiChatCards(messages, sessionId, host)
  return <NativeChatCardsContext value={cards}>{children}</NativeChatCardsContext>
}
