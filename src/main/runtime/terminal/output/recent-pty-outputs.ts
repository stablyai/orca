import { readLaunchCommandOutput } from '../wait/launched-agent-exit-watch'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { RecentPtyOutputBuffer } from './recent-pty-output-buffer'

/** The last bytes each running PTY printed, for a reader that arrives after them. */
export class RecentPtyOutputs {
  private readonly buffers = new Map<string, RecentPtyOutputBuffer>()

  append(ptyId: string, data: string): void {
    let buffer = this.buffers.get(ptyId)
    if (!buffer) {
      buffer = new RecentPtyOutputBuffer()
      this.buffers.set(ptyId, buffer)
    }
    buffer.append(data)
  }

  read(ptyId: string): string | undefined {
    return this.buffers.get(ptyId)?.read()
  }

  /** The exit frees the buffer, so keep what the PTY's last command printed for its start failure. */
  release(ptyId: string, pty: RuntimePtyWorktreeRecord | undefined): void {
    const recent = this.buffers.get(ptyId)
    // A repeated exit report finds the buffer already freed and keeps what the first one saved.
    if (pty && recent) {
      pty.lastExitOutput = {
        incarnationId: pty.incarnationId,
        text: readLaunchCommandOutput(recent.read(), { ptyExited: true })
      }
    }
    this.buffers.delete(ptyId)
  }

  forget(ptyId: string): void {
    this.buffers.delete(ptyId)
  }
}
