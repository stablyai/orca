import { RuntimeHostStatusOwner } from '#shared/remote-runtime/host-status/runtime-host-status-owner'
import type { RemoteServerLayoutManager } from './remote-server-layout-client'

export function attachStatusFeed(layouts: RemoteServerLayoutManager, environmentId: string) {
  let disconnected = false
  layouts.attachTransport({
    isManuallyDisconnected: () => disconnected,
    getInitialStatuses: () => [],
    getStatus: () => null,
    onStatusChanged: () => () => {},
    subscribeLayout: async () => ({ close: () => {} }),
    applyLayout: async () => null
  })
  return (pairingRevision: number, manuallyDisconnected = true): RuntimeHostStatusOwner =>
    new RuntimeHostStatusOwner({
      environmentId,
      pairingRevision,
      request: () => new Promise(() => {}),
      verified: () => true,
      publish: (snapshot) => {
        disconnected = manuallyDisconnected && snapshot.retired === true
        layouts.handleStatus(snapshot)
      }
    })
}
