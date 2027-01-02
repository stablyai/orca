import { PrioritySemaphore } from '../../../../concurrency/priority-semaphore'

const slots = new PrioritySemaphore(4)

/** One admitted or waiting continuation per pane; cancellation releases its caller immediately. */
export class ClaudeContinuationReads {
  private readonly requests = new Map<string, AbortController>()

  get pendingCount(): number {
    return this.requests.size
  }

  cancel(paneKey: string): void {
    this.requests.get(paneKey)?.abort()
    this.requests.delete(paneKey)
  }

  clear(): void {
    for (const paneKey of this.requests.keys()) {
      this.cancel(paneKey)
    }
  }

  async run<T>(
    paneKey: string,
    current: () => boolean,
    read: (valid: () => boolean) => Promise<T>
  ): Promise<T | null> {
    this.cancel(paneKey)
    const controller = new AbortController()
    const { signal } = controller
    this.requests.set(paneKey, controller)
    let aborted: (() => void) | undefined
    const canceled = new Promise<null>((resolve) => {
      aborted = () => resolve(null)
      signal.addEventListener('abort', aborted, { once: true })
    })
    const work = async (): Promise<T | null> => {
      const release = await slots.acquire(0, signal)
      try {
        return !signal.aborted && current() ? await read(() => !signal.aborted && current()) : null
      } finally {
        release()
      }
    }
    try {
      return await Promise.race([work(), canceled])
    } catch (error) {
      if (!signal.aborted) {
        throw error
      }
      return null
    } finally {
      if (aborted) {
        signal.removeEventListener('abort', aborted)
      }
      if (this.requests.get(paneKey) === controller) {
        this.requests.delete(paneKey)
      }
    }
  }
}
