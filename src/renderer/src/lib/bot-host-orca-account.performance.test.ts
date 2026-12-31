// @vitest-environment happy-dom
// Guards PR #45494: every card that mounted after a paired server's account was read asked it again,
// and each kept its own change listener.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const { callRuntimeRpc } = vi.hoisted(() => ({
  callRuntimeRpc: vi.fn(async () => ({ state: 'signed-in', storage: { kind: 'os-keychain' } }))
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc }))

import { useBotHostOrcaAccount } from './bot-host-orca-account'
import { emitBotsChangedWindowEvent } from './bots-changed-window-event'

afterEach(cleanup)

it('reads a host once for cards that mount one after another, and once per change', async () => {
  const mount = async (): Promise<void> => {
    await act(async () => {
      renderHook(() => useBotHostOrcaAccount('runtime:env-many-cards'))
    })
  }
  for (let card = 0; card < 200; card += 1) {
    await mount()
  }
  expect(callRuntimeRpc).toHaveBeenCalledTimes(1)

  await act(async () => emitBotsChangedWindowEvent('runtime:env-many-cards'))
  expect(callRuntimeRpc).toHaveBeenCalledTimes(2)
})
