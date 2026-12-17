import { setTimeout as delay } from 'node:timers/promises'
import { waitForPromiseWithSignal } from '../../../../../shared/concurrency/abort-signal-reason'
import {
  TERMINAL_ORDERED_INPUT_HOST_MAX_BYTES,
  TERMINAL_ORDERED_INPUT_HOST_MAX_WAITERS,
  type TerminalChatWrite,
  type TerminalInputSessionBinding
} from '../../../../../shared/terminal/input/terminal-ordered-input'
import { readTerminalSendAcknowledgment } from '../../../../../shared/terminal/pty/lifecycle/terminal-send-acknowledgment'
import type { RuntimeTerminalSend } from '../../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import type { RpcContext } from '../../core'

type Accepted = { binding: TerminalInputSessionBinding; at: number }
type Receipt = { claimed: boolean; result: PromiseWithResolvers<Accepted | null> }
type Writes = { receipts: Map<string, Receipt>; pendingBytes: number }
const byRuntime = new WeakMap<RpcContext['runtime'], Writes>()

// Separate terminal.send RPCs can reach the host out of order. Retain only their receipts.
function receipt(writes: Writes, key: string): Receipt | undefined {
  const prior = writes.receipts.get(key)
  if (prior) {
    return prior
  }
  if (writes.receipts.size >= TERMINAL_ORDERED_INPUT_HOST_MAX_WAITERS) {
    return
  }
  const entry = { claimed: false, result: Promise.withResolvers<Accepted | null>() }
  writes.receipts.set(key, entry)
  setTimeout(() => {
    entry.result.resolve(null)
    writes.receipts.delete(key)
  }, 12_000).unref()
  return entry
}

export async function sendOrderedChatWrite(
  { caller, runtime, signal }: RpcContext,
  terminal: string,
  phase: TerminalChatWrite,
  length: number,
  send: (beforeWrite: (ptyId?: string) => void) => Promise<{ send: RuntimeTerminalSend }>
): Promise<{ send: RuntimeTerminalSend }> {
  const refused = { send: { handle: terminal, accepted: false, bytesWritten: 0 } }
  const writes = byRuntime.get(runtime) ?? { receipts: new Map<string, Receipt>(), pendingBytes: 0 }
  byRuntime.set(runtime, writes)
  const bytes = length * 2
  if (signal?.aborted || writes.pendingBytes + bytes > TERMINAL_ORDERED_INPUT_HOST_MAX_BYTES) {
    return refused
  }
  const owner = caller?.kind === 'paired-device' ? caller.deviceId : undefined
  const key = (id: string): string => JSON.stringify([caller?.kind, owner, terminal, id])
  const entry = receipt(writes, key(phase.id))
  if (!entry || entry.claimed) {
    return refused
  }
  entry.claimed = true
  writes.pendingBytes += bytes
  try {
    let binding: TerminalInputSessionBinding | undefined
    if (phase.after) {
      const previous = receipt(writes, key(phase.after))
      if (!previous || previous === entry) {
        return refused
      }
      const accepted = await waitForPromiseWithSignal(previous.result.promise, signal)
      if (!accepted) {
        return refused
      }
      binding = accepted.binding
      const remaining = accepted.at + phase.delayMs - performance.now()
      if (remaining > 0) {
        await delay(remaining, undefined, { signal })
      }
    }
    const result = await send((ptyId) => {
      const current = runtime.getTerminalPromptRequestBinding(terminal)
      binding ??= current
      if (
        signal?.aborted ||
        (ptyId !== undefined && ptyId !== binding.ptyId) ||
        current.ptyId !== binding.ptyId ||
        current.generation !== binding.generation ||
        current.processIncarnation !== binding.processIncarnation
      ) {
        throw new Error('terminal_guard_not_writable')
      }
    })
    if (binding && readTerminalSendAcknowledgment(result) === 'accepted') {
      entry.result.resolve({ binding, at: performance.now() })
    }
    return result
  } finally {
    writes.pendingBytes -= bytes
    entry.result.resolve(null)
  }
}
