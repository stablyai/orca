import { afterEach, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { noopPtyIpcSurface, setPtyHostBindings, type PtyIpcSurface } from '../pty-host-bindings'
import { getLocalPtyProvider, setLocalPtyProvider, setRexPtyProvider } from '../provider/registry'
import { installPtySessionListingIpcHandler } from './session-listing'

const incumbent = getLocalPtyProvider()
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: there is no resource-view admission in this test.
const event = {} as IpcMainInvokeEvent

afterEach(() => {
  setPtyHostBindings({})
  setLocalPtyProvider(incumbent)
  setRexPtyProvider(undefined)
})

it('returns standard sessions and marks missing Rex evidence when Rex rejects', async () => {
  const handlers = new Map<string, Parameters<PtyIpcSurface['handle']>[1]>()
  setPtyHostBindings({
    ipc: { ...noopPtyIpcSurface, handle: (channel, fn) => handlers.set(channel, fn) }
  })
  const standard = { id: 'fixture@@standard', cwd: '/test', title: 'Standard' }
  const rex = { id: 'fixture@@rex-live', cwd: '/test', title: 'Rex' }
  const listRex = vi.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue([rex])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this handler and registry setup read only listProcesses and optional hooks.
  setLocalPtyProvider({ listProcesses: async () => [standard] } as unknown as IPtyProvider)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above; Rex's health is the independent input.
  setRexPtyProvider({ listProcesses: listRex } as unknown as IPtyProvider)
  installPtySessionListingIpcHandler({ getLocalPtyProviderStartupPromise: () => undefined })
  const handler = handlers.get('pty:listSessions')
  if (!handler) {
    throw new Error('Session listing handler not installed')
  }
  await expect(handler(event, { connectionId: null })).resolves.toEqual({
    rexInventoryUnavailable: true,
    sessions: [expect.objectContaining(standard)]
  })
  await expect(handler(event, { connectionId: null })).resolves.toEqual({
    sessions: [expect.objectContaining(standard), expect.objectContaining(rex)]
  })
})
