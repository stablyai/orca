import { ORDERED_ACCOUNT_PROVIDERS, type OrderedAccountProvider } from './provider-account-order'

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

/** Applies an edit to what is stored now, so windows with stale copies keep each other's choices.
 *  An empty pin removes that chat's pin. */
export function mergeChatAccountRouting(
  current: ChatAccountRouting | undefined,
  edit: ChatAccountRouting | undefined
): ChatAccountRouting {
  const next: ChatAccountRouting = { ...current }
  for (const provider of ORDERED_ACCOUNT_PROVIDERS) {
    const change = edit?.[provider]
    if (!change) {
      continue
    }
    const pins = Object.entries({ ...current?.[provider]?.pins, ...change.pins }).filter(
      ([, accountId]) => accountId
    )
    const mode = change.mode ?? current?.[provider]?.mode
    next[provider] = {
      ...(mode ? { mode } : {}),
      ...(pins.length > 0 ? { pins: Object.fromEntries(pins) } : {})
    }
  }
  return next
}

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
