import type { AgentJournalMcpApp } from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'

type Capture = Promise<AgentJournalMcpApp | null>

// Each lane holds at most four requests and reads one document at a time.
class CaptureLane {
  private readonly waiting = new Set<{
    current?: () => boolean
    run: () => Capture
    resolve: (value: AgentJournalMcpApp | null) => void
    reject: (reason: unknown) => void
  }>()
  private active = false

  schedule(read: () => Capture, current?: () => boolean): Capture {
    for (const job of this.waiting) {
      if (job.current?.() === false) {
        this.waiting.delete(job)
        job.resolve(null)
      }
    }
    if (this.waiting.size + Number(this.active) >= 4 || current?.() === false) {
      return Promise.resolve(null)
    }
    return new Promise((resolve, reject) => {
      this.waiting.add({ current, run: read, resolve, reject })
      if (!this.active && this.waiting.size === 1) {
        queueMicrotask(() => void this.drain())
      }
    })
  }

  private async drain(): Promise<void> {
    if (this.active) {
      return
    }
    this.active = true
    try {
      for (const job of this.waiting) {
        this.waiting.delete(job)
        try {
          job.resolve(job.current?.() === false ? null : await job.run())
        } catch (error) {
          job.reject(error)
        }
      }
    } finally {
      this.active = false
    }
  }
}

export class McpAppCaptureQueue {
  readonly preview = new CaptureLane()
  readonly completion = new CaptureLane()
}
