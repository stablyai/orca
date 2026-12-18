import { extractOnlyTerminalQueryReplies } from '../../../shared/terminal/protocol/queries/terminal-query-reply'
import { isUntypedTerminalInput } from '../../../shared/terminal/input/terminal-untyped-input'
import type { RuntimeStream } from '../../runtime/connection/runtime-stream-types'
import { RuntimeClientError } from '../../runtime/connection/types'

type Pending = { kind: 'keys' | 'reply'; text: string }

export type AttachInputTarget = {
  terminal: string
  clientId: string
  viewport: () => { cols: number; rows: number }
  readOnly: boolean
  /** Whether this attach holds the terminal's size, as the stream last reported. */
  ownership: { owning: boolean }
}

/** Sends local input in order, one request at a time; replies the local terminal generates travel as query replies. */
export class TerminalAttachInput {
  private readonly queue: Pending[] = []
  private draining = false
  private repliesUnsupported = false
  refusedKeys = 0

  constructor(
    private readonly stream: RuntimeStream,
    private readonly target: AttachInputTarget,
    private readonly onFatal: (error: unknown) => void
  ) {}

  push(text: string): void {
    if (!text) {
      return
    }
    const replies = extractOnlyTerminalQueryReplies(text)
    if (replies) {
      for (const reply of replies) {
        this.queue.push({ kind: 'reply', text: reply })
      }
    } else if (!this.target.readOnly) {
      const last = this.queue.at(-1)
      if (last?.kind === 'keys') {
        last.text += text
      } else {
        this.queue.push({ kind: 'keys', text })
      }
    }
    void this.drain()
  }

  /** Waits up to `limitMs` for queued input to go out; what is still queued then counts as refused. */
  async flush(limitMs: number): Promise<void> {
    const deadline = Date.now() + limitMs
    while ((this.draining || this.queue.length > 0) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    this.refusedKeys += this.queue.filter((pending) => pending.kind === 'keys').length
    this.queue.length = 0
  }

  private async drain(): Promise<void> {
    if (this.draining) {
      return
    }
    this.draining = true
    try {
      for (let next = this.queue.shift(); next; next = this.queue.shift()) {
        await (next.kind === 'reply' ? this.sendReply(next.text) : this.sendKeys(next.text))
      }
    } catch (error) {
      this.onFatal(error)
    } finally {
      this.draining = false
    }
  }

  private async sendKeys(text: string): Promise<void> {
    // Typing takes the size back, as typing in a desktop pane does; focus reports are not typing.
    if (!this.target.ownership.owning && !isUntypedTerminalInput(text)) {
      await this.stream.request('terminal.updateViewport', {
        terminal: this.target.terminal,
        client: { id: this.target.clientId, type: 'desktop' },
        viewport: this.target.viewport(),
        claim: true
      })
      this.target.ownership.owning = true
    }
    const result = await this.stream.request('terminal.send', {
      terminal: this.target.terminal,
      text,
      client: { id: this.target.clientId, type: 'desktop' }
    })
    const send = typeof result === 'object' && result !== null ? Reflect.get(result, 'send') : null
    if (typeof send !== 'object' || send === null || Reflect.get(send, 'accepted') !== true) {
      this.refusedKeys += 1
    }
  }

  private async sendReply(text: string): Promise<void> {
    if (this.repliesUnsupported) {
      return
    }
    try {
      await this.stream.request('terminal.send', {
        terminal: this.target.terminal,
        text,
        inputKind: 'query-reply',
        client: { id: this.target.clientId, type: 'desktop' }
      })
    } catch (error) {
      // Hosts before desktop query replies refuse them; dropping beats a duplicate reply typed into the program.
      if (error instanceof RuntimeClientError && error.code === 'invalid_argument') {
        this.repliesUnsupported = true
        return
      }
      throw error
    }
  }
}
