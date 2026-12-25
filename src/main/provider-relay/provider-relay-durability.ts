let durableFor: ((chatKey: string, force: boolean) => Promise<boolean> | undefined) | null = null

/** The session host's journal barrier; acks wait on it so replay after a crash loses nothing. */
export function installProviderRelayDurability(barrier: typeof durableFor): void {
  durableFor = barrier
}

/** One chat's journal barrier, for an agent that serves several chats and acks for all of them. */
export function providerRelayChatDurable(chatKey: string, force: boolean): Promise<boolean> {
  return durableFor?.(chatKey, force) ?? Promise.resolve(true)
}
