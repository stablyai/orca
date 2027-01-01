import { afterEach, expect, it, vi } from 'vitest'
import { MobileTerminalInputSender } from './mobile-terminal-input-sender'
import { noteTerminalQuestion, noteTerminalScreen } from './terminal-question'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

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
