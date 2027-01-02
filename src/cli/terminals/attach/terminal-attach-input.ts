import { isUntypedTerminalInput } from '#shared/terminal/input/terminal-untyped-input'
import type { RuntimeStream } from '../../runtime/connection/runtime-stream-types'
import { RuntimeClientError } from '../../runtime/connection/types'
import type { AttachInputPart } from './terminal-attach-input-scanner'

// Far below the local socket's 1 MiB message limit even when JSON escapes every character.
const MAX_KEYS_BATCH_CHARS = 64 * 1024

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
  private readonly queue: AttachInputPart[] = []
  private inFlight: AttachInputPart | null = null
  private repliesUnsupported = false
  refusedKeys = 0
  /** Key batches sent without a reply: delivery is unknown. */
  unconfirmedKeys = 0

  constructor(
    private readonly stream: RuntimeStream,
    private readonly target: AttachInputTarget,
    private readonly onFatal: (error: unknown) => void
  ) {}

  push(part: AttachInputPart): void {
    if (part.kind === 'keys' && this.target.readOnly) {
      return
    }
    if (part.kind === 'reply') {
      this.queue.push({ ...part })
    } else {
      for (let start = 0; start < part.text.length;) {
        let end = Math.min(start + MAX_KEYS_BATCH_CHARS, part.text.length)
        // Never split a surrogate pair across batches.
        if (end < part.text.length && /[\uD800-\uDBFF]/.test(part.text[end - 1])) {
          end -= 1
        }
        this.pushKeys(part.text.slice(start, end))
        start = end
      }
    }
    void this.drain()
  }

  private pushKeys(text: string): void {
    const last = this.queue.at(-1)
    if (last?.kind === 'keys' && last.text.length + text.length <= MAX_KEYS_BATCH_CHARS) {
      last.text += text
    } else {
      this.queue.push({ kind: 'keys', text })
    }
  }

  /** Waits up to `limitMs` for queued input to go out; what is still queued then counts as refused. */
  async flush(limitMs: number): Promise<void> {
    const deadline = Date.now() + limitMs
    while ((this.inFlight || this.queue.length > 0) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    if (this.inFlight?.kind === 'keys') {
      this.unconfirmedKeys += 1
    }
    this.refusedKeys += this.queue.filter((pending) => pending.kind === 'keys').length
    this.queue.length = 0
  }

  private async drain(): Promise<void> {
    if (this.inFlight) {
      return
    }
    try {
      for (let next = this.queue.shift(); next; next = this.queue.shift()) {
        this.inFlight = next
        await (next.kind === 'reply' ? this.sendReply(next.text) : this.sendKeys(next.text))
        this.inFlight = null
      }
    } catch (error) {
      // The host may have applied keys whose reply never came.
      if (this.inFlight?.kind === 'keys') {
        this.unconfirmedKeys += 1
      }
      this.onFatal(error)
    } finally {
      this.inFlight = null
    }
  }

  private async sendKeys(text: string): Promise<void> {
    // Typing takes the size back, as typing in a desktop pane does; focus reports are not typing.
    if (!this.target.ownership.owning && !isUntypedTerminalInput(text)) {
      const claim = await this.stream.request('terminal.updateViewport', {
        terminal: this.target.terminal,
        client: { id: this.target.clientId, type: 'desktop' },
        viewport: this.target.viewport(),
        claim: true
      })
      // An unapplied claim leaves the size with its owner; the next keys try again.
      this.target.ownership.owning = field(claim, 'updated') === true
    }
    const result = await this.stream.request('terminal.send', {
      terminal: this.target.terminal,
      text,
      client: { id: this.target.clientId, type: 'desktop' }
    })
    if (field(field(result, 'send'), 'accepted') !== true) {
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

function field(raw: unknown, key: string): unknown {
  return typeof raw === 'object' && raw !== null ? Reflect.get(raw, key) : undefined
}
