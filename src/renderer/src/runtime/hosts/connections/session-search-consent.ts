import { useEffect, useMemo, useSyncExternalStore } from 'react'
import {
  readRuntimeHostContact,
  runtimeHostContactRegainedSince,
  type RuntimeHostContact
} from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useAppStore } from '@/store'
import { runtimeStatusSubscriptionsFor } from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import { resolveAiVaultSearchSettings } from '#shared/ai-vault/search/ai-vault-search-settings'
import { createListenerSet } from '#shared/collections/listener-set'
import {
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { runtimeHostContactForEntry } from '#shared/remote-runtime/host-status/runtime-host-contact'

type Consent = { contact: RuntimeHostContact; enabled: boolean; serial: number }

const consents = new Map<string, Consent>()
const followers = createListenerSet()
let serial = 0

/** The computer's answer, while it is connected and until it reports a change or reconnects. */
function currentConsent(environmentId: string): Consent | undefined {
  const consent = consents.get(environmentId)
  return consent && !runtimeHostContactRegainedSince(consent.contact, environmentId)
    ? consent
    : undefined
}

/** Asking or searching a sleeping computer would start it. */
function isConnected(environmentId: string): boolean {
  const status = runtimeStatusSubscriptionsFor(useAppStore).readStatuses().get(environmentId)
  return runtimeHostContactForEntry(status).verdict === 'live'
}

/** The one place that says whether a computer's messages may be searched and shown right now.
 *  Undefined when not; a permit given anew has another name, so nothing old counts under it. */
export function sessionSearchPermit(hostId: string): string | undefined {
  const host = parseExecutionHostId(hostId)
  if (host?.kind === 'runtime') {
    const consent = currentConsent(host.environmentId)
    return consent?.enabled && isConnected(host.environmentId) ? `${consent.serial}` : undefined
  }
  const { enabled } = resolveAiVaultSearchSettings(useAppStore.getState().settings)
  return host?.kind === 'local' && !isWebClientLocation() && enabled ? 'local' : undefined
}

/** Asks once per connection; a computer that fails to answer counts as off until it is back. */
function askConsent(environmentId: string): void {
  if (currentConsent(environmentId) || !isConnected(environmentId)) {
    return
  }
  const contact = readRuntimeHostContact(environmentId)
  const asked: Consent = { contact, enabled: false, serial: ++serial }
  consents.set(environmentId, asked)
  void window.api.aiVault.searchStatus(toRuntimeExecutionHostId(environmentId)).then(
    ({ enabled }) => {
      // Only this question's answer counts, not one from before a change or reconnect.
      asked.enabled = enabled
      followers.notify()
    },
    () => {}
  )
}

/** The computer may have changed its mind: off until it answers again. */
export function forgetSessionSearchConsent(environmentId: string): void {
  if (consents.delete(environmentId) && followers.size() > 0) {
    askConsent(environmentId)
    followers.notify()
  }
}

/** The computer refused a search. */
export function endSessionSearchPermit(environmentId: string): void {
  const consent = consents.get(environmentId)
  if (consent) {
    consent.enabled = false
    followers.notify()
  }
}

/** The permit of each computer that may be searched now; asks those not yet known. `statuses` and
 *  the settings are read from the store, so the caller must render again when they change. */
export function useSessionSearchPermits(
  hostIds: readonly ExecutionHostId[],
  statuses: unknown
): ReadonlyMap<ExecutionHostId, string> {
  const key = useSyncExternalStore(followers.add, () =>
    hostIds.map((id) => sessionSearchPermit(id) ?? '').join('\n')
  )
  useEffect(() => {
    for (const host of hostIds.map(parseExecutionHostId)) {
      if (host?.kind === 'runtime') {
        askConsent(host.environmentId)
      }
    }
  }, [hostIds, statuses])
  return useMemo(() => {
    const permits = key.split('\n')
    return new Map(hostIds.flatMap((id, at) => (permits[at] ? [[id, permits[at]] as const] : [])))
  }, [hostIds, key])
}
