import { createContext } from 'react'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'

/** The chat whose host can read its commands' logs. Only Claude writes them. */
export type NativeChatCommandLogChat = { target: RuntimeClientTarget; sessionId: string }

export const NativeChatCommandLogChatContext = createContext<NativeChatCommandLogChat | null>(null)
