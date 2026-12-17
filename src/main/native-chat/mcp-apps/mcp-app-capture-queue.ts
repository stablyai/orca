import type { AgentJournalMcpApp } from '../../../shared/native-chat/mcp-apps/native-chat-mcp-app'

type Capture = Promise<AgentJournalMcpApp | null>

// Each lane holds at most four requests and reads one document at a time.
class CaptureLane {
  private tail: Promise<unknown> = Promise.resolve()
  private pending = 0

  schedule(read: () => Capture, current?: () => boolean): Capture {
    if (this.pending >= 4 || current?.() === false) {
      return Promise.resolve(null)
    }
    this.pending++
    const result = this.tail
      .then(() => (current?.() === false ? null : read()))
      .finally(() => {
        this.pending--
      })
    this.tail = result.catch(() => null)
    return result
  }
}

export class McpAppCaptureQueue {
  readonly preview = new CaptureLane()
  readonly completion = new CaptureLane()
}
