import { Readable } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { attachContinuation } from '../../../provider-relay/relayed-provider-continuation'
import { RelayedProviderOutput } from '../../../provider-relay/relayed-provider-output'
import { AcpRelayTurns, acpRelayFloors } from '../acp-relay-turns'

const update = (sessionUpdate: string, rest: Record<string, unknown> = {}): string =>
  JSON.stringify({
    jsonrpc: '2.0',
    method: 'session/update',
    params: { sessionId: 's', update: { sessionUpdate, ...rest } }
  })
const chunk = (text: string, messageId?: string): string =>
  update('agent_message_chunk', {
    content: { type: 'text', text },
    ...(messageId ? { messageId } : {})
  })

function rig(durable: (force: boolean) => Promise<boolean> = async () => true) {
  const acks: number[] = []
  const cuts: number[] = []
  const cutKeys: unknown[] = []
  const turns = new AcpRelayTurns()
  const output = new RelayedProviderOutput({
    stdout: new Readable({ read() {} }),
    ackFloor: turns.ackFloor(),
    durable,
    // Where a reattach would replay from, less one: the daemon keeps lines from `keepFrom` on, and
    // never gets back lines it already dropped.
    ack: async (seq, keepFrom, flags) => {
      if (flags?.cut) {
        cuts.push(seq)
        cutKeys.push(flags.cutKeys)
      }
      const replayedFrom = (keepFrom ?? seq + 1) - 1
      if (replayedFrom > (acks.at(-1) ?? 0)) {
        acks.push(replayedFrom)
      }
    }
  })
  output.restartAt(0)
  let seq = 0
  const send = async (...lines: string[]): Promise<number[]> => {
    lines.forEach((line) => output.line('relayData', ++seq, line))
    await output.settle()
    return acks
  }
  /** A prompt the app sends; resolve or reject it to answer. */
  const prompt = () => {
    let settle!: { resolve: () => void; reject: (error: Error) => void }
    const answered = turns.track(
      () =>
        new Promise<void>((resolve, reject) => {
          settle = { resolve, reject }
        })
    )
    answered.catch(() => {})
    return settle
  }
  /** The connection's parse of a line it was handed. */
  const parsed = (line: string) => turns.observeSessionUpdate(JSON.parse(line).params)
  return { output, acks, cuts, cutKeys, send, prompt, parsed, turns }
}

describe('ACP relay ack floor', () => {
  it('acks only below the start of an open call or message, so a replay rewrites each whole', async () => {
    const { send, prompt, parsed } = rig()
    const answer = prompt()
    // A chunk with an id shows the agent numbers no messages, so only open items hold.
    await send(chunk('a', 'm1'))
    expect(await send(chunk('b', 'm1'))).toEqual([])
    // A message goes on past a call under its id (OpenCode's step), so it still holds.
    await send(
      update('tool_call', {
        toolCallId: 'c1',
        status: 'in_progress',
        rawOutput: { status: 'completed' }
      })
    )
    await send(chunk('b2', 'm1'))
    const done = update('tool_call_update', { toolCallId: 'c1', status: 'completed' })
    await send(done)
    parsed(done)
    expect(await send()).toEqual([])
    // Another message doesn't end it (one resumes its id after another's within a step): both
    // hold until the prompt's answer.
    expect(await send(chunk('c', 'm2'))).toEqual([])
    answer.resolve()
    await vi.waitFor(async () => expect(await send(update('plan', { entries: [] }))).toEqual([7]))
  })

  it("lets acks past an agent-started turn's messages once that turn ends, and names it cut if it goes on", async () => {
    const { acks, cutKeys, send, prompt, turns } = rig()
    // A finished background task's report turn, with no prompt: held while it streams.
    await send(chunk('report', 'rep'), chunk(' done', 'rep'))
    expect(acks).toEqual([])
    // Its end asks for an ack itself, with no line after it.
    turns.agentTurnEnded()
    await vi.waitFor(() => expect(acks.at(-1)).toBe(2), { timeout: 3_000 })
    // The app shows a late chunk on a row of its own, so a replay must not start the message anew:
    // nothing holds, and every ack names it, also past a prompt the busy agent refused.
    prompt().reject(new Error('busy'))
    await send(chunk(' late', 'rep'))
    expect(acks.at(-1)).toBe(3)
    expect(cutKeys.at(-1)).toEqual(['["s","rep"]'])
  })

  it('acks every line handed on at a hand-off, saving streamed text first', async () => {
    // Streamed text is saved only on a forced flush; a plain settle can't ack past it.
    const { output, acks, send } = rig(async (force) => force)
    await send(chunk('a'), chunk('b'))
    expect(acks).toEqual([])
    await output.flush()
    expect(acks).toEqual([2])
  })
})

it.each(['cancelled', 'aborted'])('ends a cut relay replay when its child is %s', (status) => {
  const { continuation } = acpRelayFloors(true)
  const replay = attachContinuation(continuation, 'relay', 1, {
    replayThroughSeq: 2,
    pending: [],
    maxClientRequestId: null,
    initializeResultSent: true,
    stderrTail: '',
    exit: null,
    cutKeys: ['["child","m"]'],
    openWork: { subagent: [['child']] }
  })
  const child = (fields: Record<string, unknown>) =>
    JSON.stringify({
      jsonrpc: '2.0',
      method: 'opencode/session/child_update',
      params: { rootSessionId: 's', childSessionId: 'child', ...fields }
    })
  const update = {
    sessionUpdate: 'agent_message_chunk',
    messageId: 'm',
    content: { type: 'text', text: 'tail' }
  }
  replay?.lines(2, child({ type: 'update', update }), undefined)
  continuation.agentTurnEnded()
  expect(replay?.done).toBe(false)
  replay?.lines(3, child({ type: 'status', status }), undefined)
  expect(replay?.done).toBe(true)
})
