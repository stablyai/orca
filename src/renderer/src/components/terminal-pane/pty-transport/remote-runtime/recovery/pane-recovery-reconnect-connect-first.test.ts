// Reconnect on a pane whose WSL host waits for the user's Connect (switch off) makes that connect,
// then retries the pane; a plain retry alone would only be refused again.
import { afterEach, expect, it, vi } from 'vitest'
import type { PtyTransport } from '../../pty-transport-types'
import { createPaneRecoveryReconnect } from './TerminalPaneRecoveryPortals'

afterEach(() => vi.unstubAllGlobals())

it('connects the host first, then retries the pane', async () => {
  const connect = vi.fn(async () => ({ ok: true }))
  vi.stubGlobal('window', { api: { runtimeEnvironments: { connect } } })
  const retryRecovery = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Reconnect only retries it
  const transport = { retryRecovery } as unknown as PtyTransport
  createPaneRecoveryReconnect(() => transport, 'wsl-1')()
  expect(connect).toHaveBeenCalledExactlyOnceWith({ selector: 'wsl-1' })
  await vi.waitFor(() => expect(retryRecovery).toHaveBeenCalledOnce())
})

it('wakes the pane as the user before retrying it, so a parked retry fires', () => {
  const calls: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Reconnect only wakes and retries it
  const transport = {
    wakeForUse: (asked?: boolean) => calls.push(`wake ${asked}`),
    retryRecovery: (asked?: boolean) => calls.push(`retry ${asked}`)
  } as unknown as PtyTransport
  createPaneRecoveryReconnect(() => transport, null)()
  expect(calls).toEqual(['wake true', 'retry true'])
})
