import { afterEach, expect, it, vi } from 'vitest'
import {
  BRACKETED_PASTE_END,
  BRACKETED_PASTE_START
} from '#shared/terminal/input/terminal-bracketed-paste-text'
import { writeUnverifiable } from '#shared/terminal/pty/lifecycle/pty-write-settlement'
import { MobileTerminalInputSender } from './mobile-terminal-input-sender'
import { noteTerminalQuestion, noteTerminalScreen } from './terminal-question'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { markRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'
import { sendMobileTerminalPasteChunks } from '../session/input-controls/use-mobile-terminal-paste'

afterEach(() => {
  vi.useRealTimers()
})

it('sends a slow host only the latest queued scroll and keeps a keystroke typed mid-swipe', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(0)
  const writes: string[] = []
  const replies: (() => void)[] = []
  const host = {
    getState: () => 'connected',
    getLastConnectedAt: () => 1,
    sendRequest: (_method: string, params: { text: string }) =>
      new Promise((resolve) => {
        writes.push(params.text)
        replies.push(() =>
          resolve({ id: 'r', ok: true, result: { send: { handle: 't', accepted: true } } })
        )
      })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sender only reads state and sends requests on a direct client.
  const client = host as unknown as RpcClient
  const sender = new MobileTerminalInputSender()
  const send = (text: string, gesture: boolean) =>
    void sender.request(
      client,
      { terminal: 't', text, enter: false },
      undefined,
      false,
      gesture ? { gestureDeadline: Date.now() + 250 } : {}
    )
  const report = (i: number) => `\x1b[<65;${i};5M`
  const wheel = (i: number) => report(i).repeat(3)
  const settle = () => new Promise((resolve) => setImmediate(resolve))

  send(wheel(0), true)
  for (let i = 1; i <= 90; i++) {
    vi.setSystemTime(i * 10)
    send(wheel(i), true)
    if (i === 50) {
      send('x', false)
    }
  }
  replies.shift()!()
  await settle()
  replies.shift()!()
  await settle()

  // Three reports every 10 ms: exactly the newest 32 go, ending mid-message at 800 ms; all are under 250 ms old.
  const latest = report(80).repeat(2) + Array.from({ length: 10 }, (_, k) => wheel(81 + k)).join('')
  expect(writes).toEqual([wheel(0), 'x', latest])
})

it('retires only obsolete scroll while two terminals open, preserving typed arrows and mouse releases in sequence', async () => {
  const writes: string[] = []
  const host = {
    getState: () => 'connected',
    getLastConnectedAt: () => 1,
    sendRequest: async (
      method: string,
      params: { terminal: string; text: string; inputSequence: { seq: number } }
    ) => {
      if (method === 'terminal.openInputSession') {
        return { id: 'open', ok: true, result: { inputSessionId: params.terminal } }
      }
      writes.push(`${params.terminal}/${params.inputSequence.seq}/${params.text}`)
      return { id: 'r', ok: true, result: { send: { handle: params.terminal, accepted: true } } }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the boundary supplies connection state and the ordered terminal request port.
  const client = host as unknown as RpcClient
  const sender = new MobileTerminalInputSender()
  const send = (terminal: string, text: string, gesture = true) =>
    sender.request(
      client,
      { terminal, text, client: { id: 'phone', type: 'mobile' } },
      undefined,
      true,
      gesture ? { gestureDeadline: Infinity } : {}
    )
  sender.prepare(client, 'a', 'phone')
  const stopped = send('a', '\x1bOA')
  const key = send('a', '\x1bOA', false)
  const wheel = send('a', '\x1b[<65;2;2M')
  const release = send('a', '\x1b[<0;2;2m')
  const reversed = send('b', '\x1b[<64;3;3M')
  const down = send('b', '\x1b[M\x61!!')
  sender.cancelPendingScroll('a')

  for (const delivery of [stopped, wheel, reversed]) {
    await expect(delivery).resolves.toMatchObject({ result: { send: { accepted: false } } })
  }
  for (const delivery of [key, release, down]) {
    await expect(delivery).resolves.toMatchObject({ result: { send: { accepted: true } } })
  }
  expect(writes).toEqual(['a/1/\x1bOA', 'a/2/\x1b[<0;2;2m', 'b/1/\x1b[M\x61!!'])
})

it('keeps issued receipts after a later refusal while cancellation still retires issued work', async () => {
  const replies = new Map<number, (reply: { id: string; ok: true; result: unknown }) => void>()
  const host = {
    getState: () => 'connected',
    getLastConnectedAt: () => 1,
    sendRequest: (
      method: string,
      params: { inputSequence?: { seq: number } },
      options?: { beforeSend?: () => void }
    ) => {
      options?.beforeSend?.()
      return method === 'terminal.openInputSession'
        ? Promise.resolve({ id: 'open', ok: true, result: { inputSessionId: 'session' } })
        : new Promise((resolve) => replies.set(params.inputSequence!.seq, resolve))
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this boundary supplies the state and request port the real sender uses.
  const client = host as unknown as RpcClient
  const sender = new MobileTerminalInputSender()
  const send = (text: string, control = false) =>
    sender.request(
      client,
      { terminal: 't', text, enter: false, client: { id: 'phone', type: 'mobile' } },
      undefined,
      true,
      { control }
    )
  const settle = () => new Promise((resolve) => setImmediate(resolve))
  const reply = (seq: number, accepted: boolean) => {
    const resolve = replies.get(seq)!
    replies.delete(seq)
    resolve({ id: 'reply', ok: true, result: { send: { handle: 't', accepted, bytesWritten: 0 } } })
  }
  const text = send('text')
  const interrupt = send('\x03', true)
  const fresh = send('fresh')
  await settle()
  reply(3, false)
  await expect(fresh).resolves.toMatchObject({ result: { send: { accepted: false } } })
  await expect(send('late')).resolves.toMatchObject({ result: { send: { accepted: false } } })
  reply(1, true)
  reply(2, true)
  await expect(text).resolves.toMatchObject({ result: { send: { accepted: true } } })
  await expect(interrupt).resolves.toMatchObject({ result: { send: { accepted: true } } })
  const canceled = send('canceled')
  await settle()
  sender.cancelAll()
  await expect(canceled).resolves.toMatchObject({ result: { send: { accepted: false } } })
  reply(1, true)
  await settle()
  expect(replies.size).toBe(0)
})

// 1 is a yes in Claude and y in Codex: a sentence being typed must not allow a command nobody has read.
it('sends nothing to a terminal whose question just came up, then says which one was read', async () => {
  vi.useFakeTimers({ toFake: ['performance'] })
  const sent: unknown[] = []
  const host = {
    getState: () => 'connected',
    getLastConnectedAt: () => 1,
    sendRequest: async (
      _method: string,
      params: {
        text: string
        interactivePromptSeen?: string | null
        screenQuestionSeen?: string | null
      }
    ) => {
      sent.push([params.text, params.interactivePromptSeen, params.screenQuestionSeen])
      return { id: 'r', ok: true, result: { send: { handle: 'asks', accepted: true } } }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sender only reads state and sends requests on a direct client.
  const client = host as unknown as RpcClient
  const sender = new MobileTerminalInputSender()
  const params = (text: string) => ({ terminal: 'asks', text, enter: false })
  const type = (text: string, pressedAt?: number) =>
    sender.request(client, params(text), undefined, false, { pressedAt })
  const paste = (text: string) =>
    sender.requestSequence(client, [params(text)], undefined, false).then(([reply]) => reply)
  const refused = { result: { send: { accepted: false } } }

  await type('a')
  noteTerminalQuestion('asks', performance.now(), 'git push --force')
  vi.advanceTimersByTime(300)
  for (const reply of [await type('y'), await paste('1'), await type('typing on')]) {
    expect(reply).toMatchObject(refused)
  }
  vi.advanceTimersByTime(1_000)
  // A finger that came down before the question was up.
  await expect(type('\x1b[<0;1;1M', performance.now() - 1_200)).resolves.toMatchObject(refused)
  vi.advanceTimersByTime(400)
  await type('1')
  const digest = '3075ad321adde596001cd5aa4285cc0af9584f04a2a4f91a099cfec16747ec4c'
  expect(sent.splice(0)).toEqual([
    ['a', null, undefined],
    ['1', digest, undefined]
  ])

  // The next one waiting takes its place on the screen, and no status tells.
  noteTerminalScreen('asks', 'rm-rfbuild', true)
  vi.advanceTimersByTime(300)
  await expect(type('1')).resolves.toMatchObject(refused)
  vi.advanceTimersByTime(400)
  await type('1')
  // Claude's message box still takes the keys though it asks.
  noteTerminalScreen('asks', null, true)
  await type('b')
  expect(sent).toEqual([
    ['1', digest, 'a6b7af6e722819c59ddc2630e3fdb7cb9dae456c149f821e86f6ab80882085d2'],
    ['b', digest, null]
  ])
})

type PasteOutcome = 'accepted' | 'refused' | 'partial-write' | 'timeout' | 'unsent'

function createPasteHost(onSend: (text: string) => PasteOutcome | Promise<PasteOutcome>) {
  let sessionCount = 0
  let session: { id: string; blocked: boolean } | null = null
  const writes: { sessionId?: string; seq?: number; text: string }[] = []
  const sendReply = (handle: string, accepted: boolean, partial = false) => ({
    id: 'r',
    ok: true,
    result: {
      send: {
        handle,
        accepted,
        bytesWritten: 0,
        ...(partial ? { writeSettlement: writeUnverifiable('partial_write', true) } : {})
      }
    }
  })
  const host = {
    getState: () => 'connected',
    getLastConnectedAt: () => 1,
    sendRequest: async (
      method: string,
      params: {
        text?: string
        terminal?: string
        inputSequence?: { sessionId: string; seq: number }
      },
      options?: { beforeSend?: () => void }
    ) => {
      options?.beforeSend?.()
      if (method === 'terminal.openInputSession') {
        session = { id: `sess-${++sessionCount}`, blocked: false }
        return { id: 'o', ok: true, result: { inputSessionId: session.id } }
      }
      const text = params.text ?? ''
      const seq = params.inputSequence
      const handle = params.terminal ?? 'p'
      if (seq && (!session || session.id !== seq.sessionId || session.blocked)) {
        return sendReply(handle, false)
      }
      const outcome = await onSend(text)
      if (outcome === 'unsent') {
        throw new Error('Connection interrupted')
      }
      if (seq && session && outcome !== 'accepted') {
        session.blocked = true
      }
      if (outcome === 'timeout') {
        throw markRpcDeliveryUnknown(new Error('Request timed out: terminal.send'))
      }
      if (outcome === 'refused') {
        return sendReply(handle, false)
      }
      writes.push({ sessionId: seq?.sessionId, seq: seq?.seq, text })
      return sendReply(handle, outcome === 'accepted', outcome === 'partial-write')
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only the RPC port used by MobileTerminalInputSender.
  const client = host as unknown as RpcClient
  const runPaste = (
    payload: string,
    orderedInputSupported: boolean,
    { sender = new MobileTerminalInputSender(), chunkBytes = 10 } = {}
  ) =>
    sendMobileTerminalPasteChunks({
      client,
      terminal: 'p',
      payload,
      bracketed: true,
      deviceToken: 'phone',
      orderedInputSupported,
      chunkBytes,
      sendTerminalUserInput: (_rpc, params, options) =>
        sender.request(client, params, options, orderedInputSupported),
      sendTerminalUserInputChunks: (_rpc, chunks, options) =>
        sender.requestSequence(client, chunks, options, orderedInputSupported)
    })
  return { client, writes, runPaste }
}

const THREE_CHUNK_PASTE = `${BRACKETED_PASTE_START}1234abcdefghij1234${BRACKETED_PASTE_END}`
const PASTE_ERROR = 'Terminal input was not accepted'
const settleTurn = () => new Promise((resolve) => setImmediate(resolve))

it('closes strict paste on a fresh session after chunk-0 timeout or partial write', async () => {
  let mode: 'timeout' | 'partial' | 'refused' | 'unsent' | 'tail-accepted' = 'timeout'
  let finishFirst!: (outcome: 'timeout') => void
  const { writes, runPaste } = createPasteHost((text) => {
    if (text === BRACKETED_PASTE_END) {
      return 'accepted'
    }
    if (mode === 'partial') {
      return 'partial-write'
    }
    if (mode === 'tail-accepted') {
      return text.startsWith(BRACKETED_PASTE_START)
        ? new Promise<'timeout'>((resolve) => {
            finishFirst = resolve
          })
        : 'accepted'
    }
    return text.startsWith(BRACKETED_PASTE_START) ? mode : 'refused'
  })

  await expect(runPaste(THREE_CHUNK_PASTE, true)).rejects.toThrow(PASTE_ERROR)
  expect(writes.splice(0)).toEqual([{ sessionId: 'sess-2', seq: 1, text: BRACKETED_PASTE_END }])

  mode = 'partial'
  const singleChunk = `${BRACKETED_PASTE_START}body${BRACKETED_PASTE_END}`
  await expect(runPaste(singleChunk, true, { chunkBytes: 64 })).rejects.toThrow(PASTE_ERROR)
  expect(writes.splice(0)).toEqual([
    { sessionId: 'sess-3', seq: 1, text: singleChunk },
    { sessionId: 'sess-4', seq: 1, text: BRACKETED_PASTE_END }
  ])

  for (const refusalMode of ['refused', 'unsent'] as const) {
    mode = refusalMode
    await expect(runPaste(THREE_CHUNK_PASTE, true)).rejects.toThrow(PASTE_ERROR)
    expect(writes).toEqual([])
  }

  mode = 'tail-accepted'
  const tailAccepted = runPaste(THREE_CHUNK_PASTE, true)
  await settleTurn()
  finishFirst('timeout')
  await expect(tailAccepted).rejects.toThrow(PASTE_ERROR)
  expect(writes.map((entry) => entry.text)).toEqual(['abcdefghij', `1234${BRACKETED_PASTE_END}`])
})

it('skips chunk-0 close on legacy hosts while keeping mid-paste close', async () => {
  let mode: 'timeout-first' | 'refuse-second' = 'timeout-first'
  const { writes, runPaste } = createPasteHost((text) => {
    if (text === BRACKETED_PASTE_END) {
      return 'accepted'
    }
    if (mode === 'timeout-first') {
      return 'timeout'
    }
    return text.startsWith(BRACKETED_PASTE_START) ? 'accepted' : 'refused'
  })

  await expect(runPaste(THREE_CHUNK_PASTE, false)).rejects.toThrow(PASTE_ERROR)
  expect(writes).toEqual([])

  mode = 'refuse-second'
  await expect(runPaste(THREE_CHUNK_PASTE, false)).rejects.toThrow(PASTE_ERROR)
  expect(writes.map((entry) => entry.text)).toEqual([
    `${BRACKETED_PASTE_START}1234`,
    BRACKETED_PASTE_END
  ])
})

it('isolates active paste chunks from concurrent keys so close is not dropped', async () => {
  const gates: ((outcome: 'timeout' | 'refused') => void)[] = []
  const seenTexts: string[] = []
  const { client, writes, runPaste } = createPasteHost((text) => {
    seenTexts.push(text)
    if (text === BRACKETED_PASTE_END) {
      return 'accepted'
    }
    return new Promise<'timeout' | 'refused'>((resolve) => {
      gates.push(resolve)
    })
  })
  const sender = new MobileTerminalInputSender()
  const paste = runPaste(THREE_CHUNK_PASTE, true, { sender })
  await settleTurn()
  expect(gates).toHaveLength(3)

  const typed = sender.request(
    client,
    { terminal: 'p', text: 'x', enter: false, client: { id: 'phone', type: 'mobile' } },
    undefined,
    true
  )
  await settleTurn()
  expect(seenTexts).not.toContain('x')

  gates[0]!('timeout')
  gates[1]!('refused')
  gates[2]!('refused')
  await expect(paste).rejects.toThrow(PASTE_ERROR)
  await expect(typed).resolves.toMatchObject({ result: { send: { accepted: false } } })
  expect(writes).toEqual([{ sessionId: 'sess-2', seq: 1, text: BRACKETED_PASTE_END }])
})
