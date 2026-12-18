import { expect, it } from 'vitest'
import { clientHostRouteIdentities } from '../../client-hosts/lifecycle/paired-runtime-browser-client-host-state'
import { startBrowserRoutePartitionCleanup } from '../../routing/partitions/browser-route-partition-retirement-gate'
import { clearClientRouteProfileCookies } from './browser-client-route-cookie-clear'

it('fails a local cookie clear when the paired host disconnects during startup cleanup', async () => {
  const cleanup = Promise.withResolvers<void>()
  startBrowserRoutePartitionCleanup(() => cleanup.promise)
  clientHostRouteIdentities.set('server', {
    topoProfileId: 'local',
    authorityConnectionIdentity: 'connection',
    pairingAuthorityConnectionIdentity: 'pairing',
    legacyAuthorityConnectionIdentity: 'legacy',
    executionHostIdentity: 'host',
    legacyExecutionHostIdentity: 'legacy-host',
    storageScope: 'scope'
  })
  const clearing = clearClientRouteProfileCookies('server', 'default')
  clientHostRouteIdentities.delete('server')
  cleanup.resolve()
  expect(await clearing).toBe(false)
})
