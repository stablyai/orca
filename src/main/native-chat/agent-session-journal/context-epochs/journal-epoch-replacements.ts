import type { JournalWriterCommit } from '../journal-writer-changes'

export type JournalEpochCommit = Pick<JournalWriterCommit, 'inputChanged' | 'forkInstalled'>

/** One listener, told in the tick each epoch replacement reaches the writer. */
export class JournalEpochReplacements {
  private listener: ((replaced: Promise<JournalEpochCommit>) => void) | null = null

  notify = (replaced: Promise<JournalEpochCommit>): void => this.listener?.(replaced)

  /** Writer commands that replace the epoch announce themselves; others pass through. */
  notifyFor = <T extends JournalEpochCommit>(kind: string, written: Promise<T>): Promise<T> => {
    if (kind === 'epoch-replace' || kind === 'context-rewind' || kind === 'rewind-cut') {
      this.notify(written)
    }
    return written
  }

  observe = (listener: (replaced: Promise<JournalEpochCommit>) => void): (() => void) => {
    const registered: typeof listener = (replaced) => listener(replaced)
    this.listener = registered
    return () => {
      if (this.listener === registered) {
        this.listener = null
      }
    }
  }
}
