// Bounded tracker for connector acknowledgement reactions (Lark OnIt, Telegram 👀).
type Entry<T> = {
  accountId: string
  messageId: string
  externalId?: string
  token: Promise<T | null>
  onCancel?: () => void
}

export class ConnectorAckReactions<T> {
  private readonly pending = new Map<string, Entry<T>>()

  constructor(
    private readonly remove: (accountId: string, messageId: string, token: T) => Promise<void>,
    private readonly logPrefix = '[connector]',
    private readonly maxEntries = 500
  ) {}

  track(
    accountId: string,
    messageId: string,
    add: Promise<T | null | undefined>,
    externalId?: string,
    onCancel?: () => void
  ): void {
    const key = `${accountId}\0${messageId}`
    const prev = this.pending.get(key)
    if (prev) {
      this.pending.delete(key)
      prev.onCancel?.()
    }
    const entry: Entry<T> = {
      accountId,
      messageId,
      externalId,
      token: Promise.resolve(null),
      onCancel
    }
    const drop = (): null => (this.pending.get(key) === entry && this.pending.delete(key), null)
    entry.token = add.then((res) => (res == null ? drop() : res), drop)
    this.pending.set(key, entry)
    if (this.pending.size > this.maxEntries) {
      const oldestKey = this.pending.keys().next().value!
      const oldest = this.pending.get(oldestKey)
      this.pending.delete(oldestKey)
      oldest?.onCancel?.()
    }
  }

  setConversation(accountId: string, messageId: string, externalId: string): void {
    const entry = this.pending.get(`${accountId}\0${messageId}`)
    if (entry) {
      entry.externalId = externalId
    }
  }

  async clear(accountId: string, messageIds: readonly string[]): Promise<void> {
    await Promise.all(
      [...new Set(messageIds)].map(async (messageId) => {
        const key = `${accountId}\0${messageId}`
        const entry = this.pending.get(key)
        if (!entry) {
          return
        }
        this.pending.delete(key)
        entry.onCancel?.()
        const token = await entry.token
        if (token !== null) {
          await this.remove(accountId, messageId, token).catch((error: unknown) =>
            console.warn(`${this.logPrefix} failed to clear acknowledgement reaction`, {
              accountId,
              messageId,
              error
            })
          )
        }
      })
    )
  }

  clearConversation(accountId: string, externalId: string, oldestOnly = false): Promise<void> {
    const ids = [...this.pending.values()]
      .filter((e) => e.accountId === accountId && e.externalId === externalId)
      .map((e) => e.messageId)
    const toClear = oldestOnly ? ids.slice(0, 1) : ids
    return toClear.length > 0 ? this.clear(accountId, toClear) : Promise.resolve()
  }

  forget(accountId?: string): void {
    for (const [key, entry] of this.pending) {
      if (!accountId || entry.accountId === accountId) {
        this.pending.delete(key)
        entry.onCancel?.()
      }
    }
  }
}
