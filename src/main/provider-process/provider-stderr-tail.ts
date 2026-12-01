import { StringDecoder } from 'node:string_decoder'
import { detachInheritedReadable, type ProviderChild } from './provider-child'

export const STDERR_TAIL_MAX_CHARS = 8192

export type ProviderStderrTailOptions = {
  onOutput?: () => void
  /** Each stderr line, `cut` past `stderrLineMaxChars`; true withholds it from the tail. */
  onStderrLine?: (line: string, cut: boolean) => boolean
  /** Classification prefix cap; independent of the retained stderr tail size. */
  stderrLineMaxChars?: number
}

/** Captures the last 8 KiB of a provider's stderr and detaches cleanly at retirement without
 *  closing an inherited pipe or continuing UTF-8 decoding for surviving descendants. */
export class ProviderStderrTail {
  private tail = ''
  private line = ''
  private lineCut = false
  private detached = false
  private readonly lineMaxChars: number
  private readonly decoder = new StringDecoder('utf8')

  constructor(
    private readonly child: ProviderChild,
    private readonly options: ProviderStderrTailOptions
  ) {
    this.lineMaxChars = options.stderrLineMaxChars ?? STDERR_TAIL_MAX_CHARS
    // Use a local decoder (never setEncoding) so detaching stops UTF-8 decoding too.
    child.stderr.on('data', this.onData)
    child.stderr.once('end', this.onEnd)
  }

  read(): string {
    return this.tail
  }

  /** Stops capture, freezes the tail, and leaves any inherited stderr pipe open and draining. */
  detach(): void {
    if (this.detached) {
      return
    }
    this.detached = true
    this.child.stderr.off('data', this.onData)
    this.child.stderr.off('end', this.onEnd)
    this.flush()
    detachInheritedReadable(this.child.stderr)
    this.child.detachInheritedStream?.('stderr')
  }

  private readonly onData = (chunk: Buffer | string): void => {
    const text = typeof chunk === 'string' ? chunk : this.decoder.write(chunk)
    if (text) {
      this.append(text)
    }
    this.options.onOutput?.()
  }

  private readonly onEnd = (): void => {
    this.flush()
  }

  private append(text: string): void {
    if (this.options.onStderrLine) {
      const lines = (this.line + text).split('\n')
      const pending = lines.pop() ?? ''
      // Keep the prompt prefix until the complete line can be classified.
      lines.forEach((line, index) => this.retainLine(line, index === 0 && this.lineCut))
      this.lineCut = (lines.length === 0 && this.lineCut) || pending.length > this.lineMaxChars
      this.line = pending.slice(0, this.lineMaxChars)
    } else {
      this.tail = (this.tail + text).slice(-STDERR_TAIL_MAX_CHARS)
    }
  }

  private flush(): void {
    const trailing = this.decoder.end()
    if (trailing) {
      this.append(trailing)
    }
    this.retainLine(this.line, this.lineCut)
    this.line = ''
    this.lineCut = false
  }

  // Drop truncated lines: an unclassified suffix may contain a private sign-in URL.
  private retainLine(line: string, cut: boolean): void {
    if (line && !this.options.onStderrLine?.(line, cut) && !cut) {
      this.tail = `${this.tail}${line}\n`.slice(-STDERR_TAIL_MAX_CHARS)
    }
  }
}
