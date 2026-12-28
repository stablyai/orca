import { awaitSshStartupReady } from '../ssh/application/ssh-startup-ready'
import { getSshTargetRegistryStore } from '../ssh/targets/ssh-target-registry'
import {
  LocalSshBrowserRoute,
  localSshBrowserRouteDependencies
} from '../browser/routing/local-host-partitions/local-ssh-browser-route'

export async function openHostedSshRoute(targetId: string, signal: AbortSignal) {
  await awaitSshStartupReady()
  const dependencies = await localSshBrowserRouteDependencies()
  signal.throwIfAborted()
  const registry = getSshTargetRegistryStore()
  if (!registry) {
    throw new Error('SSH target registry unavailable')
  }
  return registry.getTarget(targetId) ? new LocalSshBrowserRoute(targetId, dependencies) : null
}
