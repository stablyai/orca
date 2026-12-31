import { StringDecoder } from 'node:string_decoder'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import { detachInheritedReadable, type ProviderChild } from './provider-child'

export const STDERR_TAIL_MAX_CHARS = 8192
const STDERR_DETAIL_MAX_CHARS = 400

/** A provider's stderr tail as error detail, capped without splitting a surrogate pair. */
export function providerStderrDetail(stderrTail: string): string {
  return sliceAtCodeUnitLimit(stderrTail.trim(), STDERR_DETAIL_MAX_CHARS)
}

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
  private tail: string
  private line: string
  private lineCut: boolean
  private detached: boolean
  private readonly lineMaxChars: number
  private readonly decoder: StringDecoder
  private readonly detachStdoutOutput: (() => void) | null

  constructor(
    private readonly child: Pick<ProviderChild, 'stdout' | 'stderr' | 'detachInheritedStream'>,
    private readonly options: ProviderStderrTailOptions
  ) {
    this.tail = ''
    this.line = ''
    this.lineCut = false
    this.detached = false
    this.decoder = new StringDecoder('utf8')
    this.lineMaxChars = options.stderrLineMaxChars ?? STDERR_TAIL_MAX_CHARS
    this.detachStdoutOutput = options.onOutput
      ? observeReaderOutput(child.stdout, options.onOutput)
      : null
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
    this.detachStdoutOutput?.()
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
      const maxChars = this.lineMaxChars
      const firstNl = text.indexOf('\n')
      if (firstNl === -1) {
        const combinedLen = this.line.length + text.length
        if (combinedLen > maxChars) {
          this.lineCut = true
          if (this.line.length < maxChars) {
            this.line += text.slice(0, maxChars - this.line.length)
          }
        } else {
          this.line += text
        }
        return
      }
      // Keep the prompt prefix until the complete line can be classified.
      const firstCombinedLen = this.line.length + firstNl
      const firstCut = this.lineCut || firstCombinedLen > maxChars
      const firstLine = firstCut
        ? this.line.length >= maxChars
          ? this.line.slice(0, maxChars)
          : this.line + text.slice(0, Math.min(firstNl, maxChars - this.line.length))
        : this.line.length > 0
          ? this.line + text.slice(0, firstNl)
          : text.slice(0, firstNl)
      this.retainLine(firstLine, firstCut)

      let start = firstNl + 1
      const textLen = text.length
      while (true) {
        const nl = text.indexOf('\n', start)
        if (nl === -1) {
          const remLen = textLen - start
          this.lineCut = remLen > maxChars
          this.line = remLen > maxChars ? text.slice(start, start + maxChars) : text.slice(start)
          return
        }
        const lineLen = nl - start
        const cut = lineLen > maxChars
        this.retainLine(cut ? text.slice(start, start + maxChars) : text.slice(start, nl), cut)
        start = nl + 1
      }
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

/** A premature data listener would drain stdout before a late reader can subscribe. */
function observeReaderOutput(
  stdout: Pick<NodeJS.ReadableStream, 'on' | 'removeListener'>,
  onOutput: () => void
): () => void {
  let detached = false
  let attached = false
  const onSubscribe = (event: string | symbol): void => {
    if (event !== 'data' && event !== 'readable') {
      return
    }
    stdout.removeListener('newListener', onSubscribe)
    // newListener fires before registration; attach after the reader via a microtask.
    queueMicrotask(() => {
      if (!detached) {
        attached = true
        stdout.on('data', onOutput)
      }
    })
  }
  stdout.on('newListener', onSubscribe)
  return () => {
    detached = true
    stdout.removeListener('newListener', onSubscribe)
    if (attached) {
      attached = false
      stdout.removeListener('data', onOutput)
    }
  }
}
