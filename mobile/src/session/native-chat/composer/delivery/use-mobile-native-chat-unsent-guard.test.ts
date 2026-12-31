import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { beforeEach, expect, it, vi } from 'vitest'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { askMobileTerminalDiscard } from '../../history/MobileTerminalLossConfirm'
import { readMobileNativeChatDraftText } from '../drafts/mobile-native-chat-draft-store'
import { readMobileNativeChatInputClear } from './mobile-native-chat-send'
import { markMobileNativeChatInputStale } from './mobile-native-chat-stale-input'
import { useMobileNativeChatUnsentGuard } from './use-mobile-native-chat-unsent-guard'

vi.mock('@react-native-async-storage/async-storage', async () => {
  const { createInMemoryAsyncStorage } =
    await import('../../../../test-support/in-memory-async-storage')
  return { default: createInMemoryAsyncStorage() }
})
vi.mock('../../../../device-store/device-store', () => ({
  processDeviceStore: () => ({ read: async () => ({ status: 'ok', values: [null] }) })
}))
vi.mock('../../history/MobileTerminalLossConfirm', () => ({ askMobileTerminalDiscard: vi.fn() }))

let line: { line: string | null; typed: number } | 'refused' = { line: '', typed: 0 }
const client = {
  sendRequest: async () =>
    line === 'refused'
      ? { id: 'rpc', ok: false, error: { code: 'runtime_error', message: 'no' } }
      : { id: 'rpc', ok: true, result: { terminal: { tail: [], composer: line } } }
}
const ask = vi.mocked(askMobileTerminalDiscard)

beforeEach(() => {
  ask.mockReset().mockResolvedValue(true)
})

async function sendOver(
  terminal: string,
  write: () => Promise<boolean> = async () => true
): Promise<{ sent: boolean; errors: string[] }> {
  const errors: string[] = []
  let send!: (text: string) => Promise<boolean>
  function Probe() {
    send = useMobileNativeChatUnsentGuard({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guard only sends requests.
      client: client as unknown as RpcClient,
      activeHandleRef: { current: terminal },
      scopeKey: `host\0guard\0${terminal}`,
      readSeededLaunchDraft: () => null,
      readAgentStatus: undefined,
      onSendError: (message) => errors.push(message),
      send: write
    })
    return null
  }
  let renderer!: ReturnType<typeof create>
  act(() => {
    renderer = create(createElement(Probe))
  })
  const sent = await send('message')
  act(() => renderer.unmount())
  return { sent, errors }
}

it('asks again when a picture was replaced by another with the same label', async () => {
  line = { line: '[Image #1]', typed: 1 }
  ask.mockImplementationOnce(async () => {
    line = { line: '[Image #1]', typed: 3 }
    return true
  })
  expect((await sendOver('replaced')).sent).toBe(true)
  expect(ask).toHaveBeenCalledTimes(2)
})

it('sends nothing over a line the host could not read, even after its own unfinished send', async () => {
  line = 'refused'
  markMobileNativeChatInputStale('unread')
  expect(await sendOver('unread')).toEqual({ sent: false, errors: ['Message not sent'] })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the read only sends requests.
  const args = { client: client as unknown as RpcClient, terminal: 'unread', deadline: Infinity }
  expect(await readMobileNativeChatInputClear(args)).toBeNull()
  // A command asks nothing, so it leaves a person's words alone.
  line = { line: 'report', typed: 1 }
  expect(await readMobileNativeChatInputClear({ ...args, keepsLine: true })).toBeNull()
})

it('clears nothing typed after the line was agreed to go', async () => {
  line = { line: 'report', typed: 1 }
  const clears = async (): Promise<boolean> => {
    line = { line: 'late pier', typed: 2 }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the read only sends requests.
    const args = { client: client as unknown as RpcClient, terminal: 'late', deadline: Infinity }
    return (await readMobileNativeChatInputClear(args)) !== null
  }
  expect((await sendOver('late', clears)).sent).toBe(false)
})

it('saves words typed after its own unfinished send', async () => {
  line = { line: '[Image #1] report', typed: 1 }
  markMobileNativeChatInputStale('words')
  expect((await sendOver('words')).sent).toBe(true)
  expect(ask).toHaveBeenCalledTimes(1)
  expect(readMobileNativeChatDraftText('host\0guard\0words')).toBe('report')
})
