import type { OrderedAccountProvider } from './provider-account-order'

export type ChatPoolMode = 'selected' | 'sequential' | 'spread'
export type ChatAccountRouting = Partial<
  Record<
    OrderedAccountProvider,
    {
      mode?: ChatPoolMode
      pins?: Record<string, string>
    }
  >
>

export function chatAccountPolicy(
  settings: { nativeChatAccountRouting?: ChatAccountRouting; automaticAccountSwitching?: boolean },
  provider: OrderedAccountProvider,
  sessionId: string
) {
  const config = settings.nativeChatAccountRouting?.[provider]
  const pin = config?.pins?.[sessionId]
  if (typeof pin === 'string' && pin.length > 0) {
    return { mode: 'pin' as const, pin }
  }
  const mode = config?.mode
  return settings.automaticAccountSwitching && (mode === 'spread' || mode === 'sequential')
    ? { mode }
    : null
}
