import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import {
  readRuntimeHostContact,
  runtimeHostContactRegainedSince,
  type RuntimeHostContact
} from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { hostWindowEvent } from '@/lib/host-window-event'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'

type Consent = { contact: RuntimeHostContact; enabled: boolean }

const consents = new Map<string, Consent>()
const changed = hostWindowEvent('orca:session-search-consent-changed')

function currentConsent(environmentId: string): Consent | undefined {
  const consent = consents.get(environmentId)
  return consent && !runtimeHostContactRegainedSince(consent.contact, environmentId)
    ? consent
    : undefined
}

/** The computer's own answer, held for this connection or until it reports a change. */
export function rememberSessionSearchConsent(environmentId: string, enabled: boolean): void {
  consents.set(environmentId, { contact: readRuntimeHostContact(environmentId), enabled })
  changed.emit(toRuntimeExecutionHostId(environmentId))
}

export function forgetSessionSearchConsent(environmentId: string): void {
  if (consents.delete(environmentId)) {
    changed.emit(toRuntimeExecutionHostId(environmentId))
  }
}

/** Asks once per connection; a computer that fails to answer counts as off until it is back. */
function askSessionSearchConsent(environmentId: string): void {
  if (currentConsent(environmentId)) {
    return
  }
  const asked: Consent = { contact: readRuntimeHostContact(environmentId), enabled: false }
  consents.set(environmentId, asked)
  void window.api.aiVault.searchStatus(toRuntimeExecutionHostId(environmentId)).then(
    ({ enabled }) => {
      // A change reported meanwhile asked again.
      if (enabled && consents.get(environmentId) === asked) {
        asked.enabled = true
        changed.emit(toRuntimeExecutionHostId(environmentId))
      }
    },
    () => {}
  )
}

/** Which of these connected computers let their messages be searched; asks those not yet known. */
export function useSessionSearchConsent(environmentIds: readonly string[]): ReadonlySet<string> {
  const subscribe = useCallback(
    (listener: () => void) => {
      const stops = environmentIds.map((id) =>
        changed.on(() => {
          askSessionSearchConsent(id)
          listener()
        }, toRuntimeExecutionHostId(id))
      )
      return () => stops.forEach((stop) => stop())
    },
    [environmentIds]
  )
  const enabledIds = useSyncExternalStore(subscribe, () =>
    environmentIds.filter((id) => currentConsent(id)?.enabled).join('\n')
  )
  useEffect(() => environmentIds.forEach(askSessionSearchConsent), [environmentIds])
  return useMemo(() => new Set(enabledIds.split('\n')), [enabledIds])
}
