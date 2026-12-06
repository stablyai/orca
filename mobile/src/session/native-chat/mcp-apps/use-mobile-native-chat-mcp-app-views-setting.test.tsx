// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'

type Listener = (event: { type: string; keys?: string[] }) => void
const listeners = new Map<RpcClient, Listener>()
const answers = new Map<RpcClient, unknown>()
const listenedBeforeRead: boolean[] = []

vi.mock('../../../transport/connection/shared-client-events', () => ({
  subscribeSharedClientEvents: (client: RpcClient, listener: Listener) => {
    listeners.set(client, listener)
    return () => listeners.delete(client)
  }
}))
vi.mock('../../../transport/rpc/rpc-operation', () => ({
  defineRpcOperation: (definition: unknown) => definition,
  bindDeferredRpcOperation: () => ({
    request: async (client: RpcClient) => {
      listenedBeforeRead.push(listeners.has(client))
      return answers.get(client)
    },
    interpret: (value: unknown) => ({ accepted: true, value })
  })
}))

const { useMobileNativeChatMcpAppViewsSetting } =
  await import('./use-mobile-native-chat-mcp-app-views-setting')

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook only keys by the client and hands it to the mocked modules.
const client = (): RpcClient => ({}) as RpcClient
const seen: (boolean | null)[] = []
function Probe({ host }: { host: RpcClient }): null {
  seen.push(useMobileNativeChatMcpAppViewsSetting(host))
  return null
}
const settle = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

describe("the phone's MCP App views setting", () => {
  beforeEach(() => {
    listeners.clear()
    answers.clear()
    seen.length = 0
    listenedBeforeRead.length = 0
  })

  it('follows the host when it changes, while a card is mounted', async () => {
    const host = client()
    answers.set(host, true)
    const root = createRoot(document.createElement('div'))
    act(() => root.render(<Probe host={host} />))
    await settle()
    expect(seen.at(-1)).toBe(true)
    answers.set(host, false)
    act(() => listeners.get(host)?.({ type: 'settingsChanged', keys: ['theme'] }))
    await settle()
    expect(seen.at(-1)).toBe(true)
    act(() => listeners.get(host)?.({ type: 'settingsChanged', keys: ['nativeChatMcpAppViews'] }))
    await settle()
    expect(seen.at(-1)).toBe(false)
    answers.set(host, true)
    act(() => listeners.get(host)?.({ type: 'settingsChanged', keys: ['nativeChatMcpAppViews'] }))
    await settle()
    expect(seen.at(-1)).toBe(true)
    act(() => root.unmount())
  })

  it('listens to the host before its first read, so a change in between is not lost', async () => {
    const host = client()
    answers.set(host, true)
    const root = createRoot(document.createElement('div'))
    act(() => root.render(<Probe host={host} />))
    await settle()
    expect(listenedBeforeRead).toEqual([true])
    act(() => root.unmount())
  })

  it('forgets the answer when no card is mounted, so a later card waits for a fresh one', async () => {
    const host = client()
    answers.set(host, true)
    const root = createRoot(document.createElement('div'))
    act(() => root.render(<Probe host={host} />))
    await settle()
    expect(seen.at(-1)).toBe(true)
    act(() => root.unmount())
    let release: (value: boolean) => void = () => undefined
    answers.set(host, new Promise<boolean>((resolve) => (release = resolve)))
    const again = createRoot(document.createElement('div'))
    act(() => again.render(<Probe host={host} />))
    expect(seen.at(-1)).toBeNull()
    await act(async () => release(false))
    await settle()
    expect(seen.at(-1)).toBe(false)
    act(() => again.unmount())
  })

  it("never shows another host's answer while the new host has not answered", async () => {
    const first = client()
    const second = client()
    answers.set(first, true)
    let release: (value: boolean) => void = () => undefined
    answers.set(second, new Promise<boolean>((resolve) => (release = resolve)))
    const root = createRoot(document.createElement('div'))
    act(() => root.render(<Probe host={first} />))
    await settle()
    expect(seen.at(-1)).toBe(true)
    act(() => root.render(<Probe host={second} />))
    expect(seen.at(-1)).toBeNull()
    await act(async () => release(false))
    await settle()
    expect(seen.at(-1)).toBe(false)
    act(() => root.unmount())
  })
})
