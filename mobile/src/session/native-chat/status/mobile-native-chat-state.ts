import { createContext } from 'react'

const ORDER = [
  'outage',
  'moving',
  'waiting',
  'agent',
  'paused',
  'notSent',
  'startFailed',
  'limit'
] as const

export type MobileNativeChatState = (typeof ORDER)[number]

/** The one thing a chat says is the matter, the first that applies. The others wait until it is over.
 *  Its header, its card and its transcript all go by this. */
export function pickMobileNativeChatState(
  applies: Partial<Record<MobileNativeChatState, boolean>>
): MobileNativeChatState | null {
  return ORDER.find((state) => applies[state] === true) ?? null
}

/** The state the chat around a row says; null where nothing says one. */
export const MobileNativeChatStateContext = createContext<MobileNativeChatState | null>(null)
