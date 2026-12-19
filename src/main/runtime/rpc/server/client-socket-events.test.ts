import { afterEach, expect, it, vi } from 'vitest'
import type { PluginService } from '../../../plugins/plugin-service'
import { runtimePanelOwner, setPluginServiceForRpc } from '../methods/plugins/plugin-rpc-slots'
import type { AuthenticatedMobileSocket } from '../mobile/mobile-socket-wiring'
import { ClientSocketEvents } from './client-socket-events'

afterEach(() => setPluginServiceForRpc(null))

it('releases the panel sessions a socket opened when it closes, under the owner the plugin RPCs bind them to', () => {
  const revokeOwner = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a socket's close reads only panels.revokeOwner from the plugin service.
  setPluginServiceForRpc({ panels: { revokeOwner } } as unknown as PluginService)
  const events = new ClientSocketEvents(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: released() calls only these members of the host.
    {
      dispatchAborts: { abortAll: () => undefined },
      stagedReplies: { dropSocket: () => undefined },
      serverRelay: { relay: null },
      binaryStreams: { closeChannels: () => undefined, dropHandlers: () => undefined },
      runtime: { parts: { events: { subscriptions: { cleanupForConnection: () => undefined } } } },
      desktopClients: { forget: () => undefined },
      forgetPeerViewPicks: () => undefined
    } as unknown as ConstructorParameters<typeof ClientSocketEvents>[0]
  )

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: released() reads only ws, connectionId and device.
  events.released({
    ws: {},
    connectionId: 'conn-7',
    device: {}
  } as unknown as AuthenticatedMobileSocket)

  expect(revokeOwner).toHaveBeenCalledWith(runtimePanelOwner('conn-7'))
})
