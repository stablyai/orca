import { BrowserError } from '../../browser-error'
import type { QueuedCommand } from './agent-browser-queued-command'

/** Runs each page's commands one at a time, in the order they arrived. */
export class AgentPageQueues {
  private readonly waiting = new Map<string, QueuedCommand[]>()
  private readonly running = new Map<string, QueuedCommand>()

  runningCommand(sessionName: string): QueuedCommand | undefined {
    return this.running.get(sessionName)
  }

  hasPendingWork(sessionName: string): boolean {
    return this.running.has(sessionName) || (this.waiting.get(sessionName)?.length ?? 0) > 0
  }

  /** Adds a command without starting it; the result takes it back out if it has not started. */
  add(sessionName: string, command: QueuedCommand): () => void {
    let queue = this.waiting.get(sessionName)
    if (!queue) {
      queue = []
      this.waiting.set(sessionName, queue)
    }
    const pageQueue = queue
    pageQueue.push(command)
    return () => {
      const waitingAt = pageQueue.indexOf(command)
      if (waitingAt !== -1) {
        pageQueue.splice(waitingAt, 1)
      }
    }
  }

  async process(sessionName: string): Promise<void> {
    const queue = this.waiting.get(sessionName)
    if (!queue || this.running.has(sessionName)) {
      return
    }

    while (queue.length > 0) {
      const cmd = queue.shift()!
      this.running.set(sessionName, cmd)
      try {
        const result = await cmd.execute()
        cmd.resolve(result)
      } catch (error) {
        cmd.reject(error)
      }
    }

    if (this.waiting.get(sessionName) === queue) {
      this.waiting.delete(sessionName)
      this.running.delete(sessionName)
    }
  }

  rejectForClosedSession(sessionName: string): void {
    const queue = this.waiting.get(sessionName)
    this.waiting.delete(sessionName)
    this.running.delete(sessionName)
    if (queue) {
      const err = new BrowserError(
        'browser_tab_closed',
        'Tab was closed while commands were queued'
      )
      for (const cmd of queue) {
        cmd.reject(err)
      }
      queue.length = 0
    }
  }
}
