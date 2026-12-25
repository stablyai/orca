import { afterEach, expect, it, vi } from 'vitest'
import { MobileTerminalInputSender } from './mobile-terminal-input-sender'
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
