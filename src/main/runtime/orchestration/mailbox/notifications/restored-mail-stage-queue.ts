/** `settles`: a chat still holds earlier mail of it, so even a cold chat's pass reads what that became.
 *  `taken`: an ordinary delivery already offered it, new mail included. */
export type RestoredMailEntry = { handle: string; dueAt: number; settles: boolean; taken: boolean }

/** Mailboxes waiting for one recheck stage, oldest first: one stage adds a fixed delay, so each stays in
 *  due order and a tick reads only its heads. */
export class RestoredMailStageQueue {
  private entries: RestoredMailEntry[] = []
  private head = 0

  push(entry: RestoredMailEntry): void {
    this.entries.push(entry)
  }

  peek(): RestoredMailEntry | undefined {
    return this.entries[this.head]
  }

  shift(): RestoredMailEntry | undefined {
    const entry = this.entries[this.head++]
    if (this.head === this.entries.length) {
      this.entries = []
      this.head = 0
    }
    return entry
  }

  clear(): void {
    this.entries = []
    this.head = 0
  }

  get size(): number {
    return this.entries.length - this.head
  }
}
