const ORDER = ['outage', 'waiting', 'startFailed', 'notSent'] as const

type MobileNativeChatState = (typeof ORDER)[number]

/** The one thing a chat says is the matter, the first that applies. The others wait until it is over. */
export function pickMobileNativeChatState(
  applies: Partial<Record<MobileNativeChatState, boolean>>
): MobileNativeChatState | null {
  return ORDER.find((state) => applies[state] === true) ?? null
}
