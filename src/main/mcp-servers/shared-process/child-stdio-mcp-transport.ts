// An MCP transport over a child Orca started itself, so the SDK's client speaks to it without the
// SDK spawning anything: the child comes from @orca/process-host, which owns Windows quoting and hiding.
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { ReadBuffer, serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'

const ignoreStreamError = (): void => {}

/** A message refused before any of it was written, so the child never saw it. */
export class ChildMessageNotSentError extends Error {
  constructor() {
    super('The server’s process has ended.')
    this.name = 'ChildMessageNotSentError'
  }
}

export class ChildStdioMcpTransport implements Transport {
  onclose?: () => void
  onerror?: (error: Error) => void
  onmessage?: (message: JSONRPCMessage) => void
  // One message past the SDK's 10 MiB default would end the server for every agent using it.
  private readonly buffer = new ReadBuffer({ maxBufferSize: 64 * 1024 * 1024 })
  private closed = false
  private readonly onStdoutData = (chunk: Buffer): void => {
    if (this.closed) {
      return
    }
    try {
      this.buffer.append(chunk)
    } catch (error) {
      this.onerror?.(error instanceof Error ? error : new Error(String(error)))
      void this.close()
      return
    }
    for (;;) {
      let message: JSONRPCMessage | null
      try {
        message = this.buffer.readMessage()
      } catch {
        // A line that isn't JSON-RPC (a server logging to stdout) is skipped, as agents skip it.
        continue
      }
      if (!message) {
        return
      }
      this.onmessage?.(message)
    }
  }
  private readonly onStreamError = (error: Error): void => {
    this.onerror?.(error)
  }
  private readonly onCloseSignal = (): void => {
    void this.close()
  }

  constructor(private readonly child: ChildProcessWithoutNullStreams) {}

  async start(): Promise<void> {
    this.child.stdout.on('data', this.onStdoutData)
    this.child.stdout.on('error', this.onStreamError)
    this.child.stdin.on('error', this.onStreamError)
    // A child that ends its stdout can't reply any more, even if it keeps running.
    this.child.stdout.once('end', this.onCloseSignal)
    this.child.once('close', this.onCloseSignal)
  }

  send(message: JSONRPCMessage): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.closed || !this.child.stdin.writable) {
        reject(new ChildMessageNotSentError())
        return
      }
      this.child.stdin.write(serializeMessage(message), (error) => {
        if (error) {
          // Part of the message may have reached the child, which can then act on it without Orca
          // knowing which request it answers, so a child that can't be written to is retired.
          void this.close()
          reject(error)
        } else {
          resolve()
        }
      })
    })
  }

  /** Ends stdin, which most stdio servers take as their cue to exit; the owner kills the rest. */
  async close(): Promise<void> {
    if (this.closed) {
      return
    }
    this.closed = true
    this.child.stdout.off('data', this.onStdoutData)
    this.child.stdout.off('error', this.onStreamError)
    this.child.stdout.off('end', this.onCloseSignal)
    this.child.stdin.off('error', this.onStreamError)
    this.child.off('close', this.onCloseSignal)
    // Absorb late EPIPE/pipe errors on a still-live child after close without retaining `this`.
    this.child.stdin.on('error', ignoreStreamError)
    this.child.stdout.on('error', ignoreStreamError)
    this.buffer.clear()
    this.child.stdin.end()
    this.onclose?.()
  }
}

const STDERR_LOG_BUDGET_BYTES = 4 * 1024

/** The first few KiB of what the child writes to stderr, as warnings under its name. */
export function logChildStderr(name: string, child: ChildProcessWithoutNullStreams): void {
  let budget = STDERR_LOG_BUDGET_BYTES
  child.stderr.on('data', (chunk: Buffer) => {
    if (budget <= 0) {
      return
    }
    const text = chunk.toString('utf8', 0, Math.min(chunk.length, budget)).trimEnd()
    budget -= chunk.length
    console.warn(`[mcp-servers] ${name}: ${text}${budget <= 0 ? ' (further output dropped)' : ''}`)
  })
  child.stderr.on('error', () => {})
}
