import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { expect, it, vi } from 'vitest'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { useMobileManagedInstall, type MobileManagedInstall } from './use-mobile-managed-install'

const IDLE = { available: false, source: null, operation: null }

// A phone cannot end one subscription, so one per visit piles up on the computer until it disconnects.
it.each([10, 100])('keeps one listener on the computer over %i visits', async (visits) => {
  let publish = (_frame: unknown): void => {}
  const subscribe = vi.fn((_method: string, _params: unknown, onData: (frame: unknown) => void) => {
    publish = onData
    return () => {}
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook only subscribes.
  const client = { subscribe } as unknown as RpcClient
  let seen: MobileManagedInstall | null = null
  const Chat = (): null => {
    seen = useMobileManagedInstall(client, 'codex', true)
    return null
  }
  const visit = async (): Promise<ReactTestRenderer> => {
    let chat: ReactTestRenderer | undefined
    await act(async () => {
      chat = create(createElement(Chat))
    })
    return chat!
  }
  for (let count = 0; count < visits; count++) {
    const chat = await visit()
    act(() => chat.unmount())
  }
  expect(subscribe).toHaveBeenCalledTimes(1)

  // Between visits it still hears the computer, and a stream the host ended is opened again.
  publish({ ...IDLE, available: true })
  await visit()
  expect(seen).toMatchObject({ available: true })
  await act(async () => publish({ type: 'end' }))
  await visit()
  expect(subscribe).toHaveBeenCalledTimes(2)
})
