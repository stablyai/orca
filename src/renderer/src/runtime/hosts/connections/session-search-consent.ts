import { useEffect, useSyncExternalStore } from 'react'
import {
  readRuntimeHostContact,
  runtimeHostContactRegainedSince,
  subscribeRuntimeHostContactRegained,
  type RuntimeHostContact
} from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useAppStore } from '@/store'
import { useShallow } from '@/store/shallow'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { resolveAiVaultSearchSettings } from '#shared/ai-vault/search/ai-vault-search-settings'
import { createListenerSet } from '#shared/collections/listener-set'
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { runtimeHostContactForEntry } from '#shared/remote-runtime/host-status/runtime-host-contact'

type Consent = { contact: RuntimeHostContact; enabled: boolean; serial: number }

const consents = new Map<string, Consent>()
const followers = createListenerSet()
let serial = 0
let localSerial = 0

/** The computer's answer, while it is connected and until it reports a change or reconnects. */
function currentConsent(environmentId: string): Consent | undefined {
  const consent = consents.get(environmentId)
  return consent && !runtimeHostContactRegainedSince(consent.contact, environmentId)
    ? consent
    : undefined
}

/** Asking or searching a sleeping computer would start it. */
function isConnected(environmentId: string): boolean {
  const status = readRuntimeStatuses().get(environmentId)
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
  // Read on every settings change, so each time it is turned on has its own name.
  localSerial = enabled ? localSerial : ++serial
  return enabled && host?.kind === 'local' && !isWebClientLocation() ? `${localSerial}` : undefined
}

/** Asks once per connection; a computer that fails to answer counts as off until it is back. */
function askConsent(hostId: ExecutionHostId): void {
  const host = parseExecutionHostId(hostId)
  const environmentId = host?.kind === 'runtime' ? host.environmentId : null
  if (!environmentId || currentConsent(environmentId) || !isConnected(environmentId)) {
    return
  }
  const contact = readRuntimeHostContact(environmentId)
  const asked: Consent = { contact, enabled: false, serial: ++serial }
  consents.set(environmentId, asked)
  void window.api.aiVault.searchStatus(hostId).then(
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
  consents.delete(environmentId)
  followers.notify()
}

export function endSessionSearchPermit(hostId: string): void {
  const host = parseExecutionHostId(hostId)
  const consent = host?.kind === 'runtime' && consents.get(host.environmentId)
  if (consent) {
    consent.enabled = false
    followers.notify()
  }
}

/** The permit of each computer that may be searched now; asks those not yet known. `statuses` is
 *  read from its store, so the caller must render again when it changes. */
export function useSessionSearchPermits(
  hostIds: readonly ExecutionHostId[],
  statuses: unknown
): ReadonlyMap<ExecutionHostId, string> {
  useEffect(() => {
    const ask = (): void => hostIds.forEach(askConsent)
    ask()
    return followers.subscribe(ask)
  }, [hostIds, statuses])
  useEffect(() => {
    const stops = hostIds.flatMap((id) => {
      const host = parseExecutionHostId(id)
      return host?.kind === 'runtime'
        ? [subscribeRuntimeHostContactRegained(host.environmentId, followers.notify)]
        : []
    })
    return () => stops.forEach((stop) => stop())
  }, [hostIds])
  useEffect(() => subscribeAppStoreKeys(['settings'], followers.notify), [])
  const sameUnlessChanged = useShallow((permits: ReadonlyMap<ExecutionHostId, string>) => permits)
  return useSyncExternalStore(followers.subscribe, () =>
    sameUnlessChanged(
      new Map(
        hostIds
          .map((id) => [id, sessionSearchPermit(id) ?? ''] as const)
          .filter(([, permit]) => permit)
      )
    )
  )
}
