import type { z } from 'zod'
import {
  AGENT_TUI_CLEAR_INPUT_MAX,
  isTooTallForAgentTuiClear
} from '#shared/agent-launch/startup/agent-tui-input-clear'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { writeUnverifiable } from '#shared/terminal/pty/lifecycle/pty-write-settlement'
import type { TerminalSend } from '#shared/rpc-contract/terminal/terminal-unary-params'
import type { RuntimeTerminalSend } from '#shared/terminal/runtime/runtime-terminal-send-contract'
import { sleep } from '#shared/timers/sleep'
import type { RpcContext } from '../../core'

type SendParams = z.infer<typeof TerminalSend>
type Send = (params: SendParams, context: RpcContext) => Promise<{ send: RuntimeTerminalSend }>

// Agent TUIs take a clear that arrives with the body as pasted text and drop it.
const CLEAR_SETTLE_MS = 140

const queues = new Map<string, Promise<void>>()
const running = new Map<string, { overtaken: boolean }>()

/** Several writes and then the send, asked for at once, so a phone may leave before the first is answered. */
export function withPrecedingWrites(send: Send): Send {
  return (params, context) => {
    const { terminal } = params
    if (!params.clearInput && !params.precedingWrites) {
      // Escape or any other key from the phone ends what the rest was aimed at.
      const turn = running.get(terminal)
      if (turn && params.client?.type === 'mobile' && params.inputKind !== 'query-reply') {
        turn.overtaken = true
      }
      return send(params, context)
    }
    return runKeyedSerializedOperation(queues, terminal, async () => {
      const turn = { overtaken: false }
      running.set(terminal, turn)
      try {
        return await writeInOrder(params, context, send, turn)
      } finally {
        running.delete(terminal)
      }
    })
  }
}

async function writeInOrder(
  params: SendParams,
  context: RpcContext,
  send: Send,
  turn: { readonly overtaken: boolean }
): Promise<{ send: RuntimeTerminalSend }> {
  const refused = { send: { handle: params.terminal, accepted: false, bytesWritten: 0 } }
  const writes = [...(params.precedingWrites ?? [])]
  if (params.clearInput) {
    const draft = await context.runtime.parts.queries
      .readTerminal(params.terminal, { screen: true, limit: 1 })
      .then((read) => read.draft)
      // An unreadable screen still gets the widest clear.
      .catch(() => undefined)
    if (
      turn.overtaken ||
      [draft, params.resolvedLaunchDraft?.text].some(isTooTallForAgentTuiClear)
    ) {
      return refused
    }
    writes.unshift({ text: AGENT_TUI_CLEAR_INPUT_MAX, settleMs: CLEAR_SETTLE_MS })
  }
  let written = false
  let result: { send: RuntimeTerminalSend } = refused
  try {
    for (const { text, settleMs } of writes) {
      const step = { ...params, text, enter: undefined, resolvedLaunchDraft: undefined }
      result = await send(step, context)
      if (!result.send.accepted) {
        break
      }
      written = true
      // Once typing has begun it finishes, though the phone that asked is gone.
      context = { ...context, signal: undefined }
      await sleep(settleMs)
      if (turn.overtaken) {
        result = refused
        break
      }
    }
    if (result.send.accepted || writes.length === 0) {
      result = await send(params, context)
    }
  } catch (error) {
    if (!written || !params.requireWriteSettlement) {
      throw error
    }
    result = refused
  }
  // Keys that landed may have moved the dialog on, so its answer is not simply unsent.
  return written && !result.send.accepted && params.requireWriteSettlement
    ? { send: { ...result.send, writeSettlement: writeUnverifiable('partial_write', true) } }
    : result
}
