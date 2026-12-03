type Account = {
  id: string
  previous?: Account
  next?: Account
}

/** FIFO account order with immediate removal when a launch takes a queued account. */
export class ClaudeSettingsAccountOrder {
  private readonly accounts = new Map<string, Account>()
  private head?: Account
  private tail?: Account

  get first(): string | undefined {
    return this.head?.id
  }

  has(id: string): boolean {
    return this.accounts.has(id)
  }

  add(id: string): void {
    if (this.accounts.has(id)) {
      return
    }
    const account = { id, previous: this.tail }
    if (this.tail) {
      this.tail.next = account
    } else {
      this.head = account
    }
    this.tail = account
    this.accounts.set(id, account)
  }

  delete(id: string): void {
    const account = this.accounts.get(id)
    if (!account) {
      return
    }
    if (account.previous) {
      account.previous.next = account.next
    } else {
      this.head = account.next
    }
    if (account.next) {
      account.next.previous = account.previous
    } else {
      this.tail = account.previous
    }
    this.accounts.delete(id)
  }

  keys(): IterableIterator<string> {
    return this.accounts.keys()
  }

  clear(): void {
    this.accounts.clear()
    this.head = this.tail = undefined
  }
}
