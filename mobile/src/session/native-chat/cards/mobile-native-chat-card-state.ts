// The phone chat's card state: the shared card hooks and the contexts card components read.
// Kept apart from the provider, which imports the card components themselves.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { OrcaUiComponent } from '../../../../../src/shared/native-chat/cards/orca-ui-catalog'
import type { OrcaUiScope } from '../../../../../src/shared/native-chat/cards/orca-ui-resolve'
import {
  createOrcaUiChatCardHooks,
  type OrcaUiCardHost,
  type OrcaUiChatCards,
  type OrcaUiSurfaceRender
} from '../../../../../src/shared/native-chat/cards/use-orca-ui-chat-cards'

export const { useOrcaUiChatCards, useOrcaUiSurfaceRender, useOrcaUiCardFile } =
  createOrcaUiChatCardHooks({ useCallback, useEffect, useMemo, useRef, useState })

export type MobileNativeChatCards = OrcaUiChatCards & { host: OrcaUiCardHost | null }

export const MobileNativeChatCardsContext = createContext<MobileNativeChatCards | null>(null)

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
