import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  runtimeHostContactForEntry,
  type RuntimeHostContact
} from '../../../../../shared/remote-runtime/host-status/runtime-host-contact'
import { readLocalPeerFingerprint } from './remote-paired-server-redirect'

/** At launch Orca loads its pairings and connects to them by itself; a link waits this long for it. */
const SETTLE_TIMEOUT_MS = 15_000

const HOST_FIELDS = [
  'runtimeEnvironments',
  'runtimeEnvironmentCatalogHydrated',
  'runtimeStatusByEnvironmentId'
] as const

export type OrcaChatLinkHost =
  | { kind: 'host'; target: RuntimeClientTarget }
  | { kind: 'offline'; name: string }
  | { kind: 'unpaired' }

function settled(contact: RuntimeHostContact): boolean {
  return (
    contact.verdict !== 'unverifiable' ||
    contact.reason === 'transport-down' ||
    contact.reason === 'probe-failed'
  )
}

/** Null while Orca is still loading its pairings or making this one's connection. */
function pairedHost(fingerprint: string, waiting: boolean): OrcaChatLinkHost | null {
  const state = useAppStore.getState()
  const paired = state.runtimeEnvironments.find((row) => row.peerFingerprint === fingerprint)
  if (!paired) {
    return waiting && !state.runtimeEnvironmentCatalogHydrated ? null : { kind: 'unpaired' }
  }
  const contact = runtimeHostContactForEntry(state.runtimeStatusByEnvironmentId.get(paired.id))
  if (contact.verdict === 'live') {
    return { kind: 'host', target: { kind: 'environment', environmentId: paired.id } }
  }
  return waiting && !settled(contact) ? null : { kind: 'offline', name: paired.name }
}

/** The host a link's fingerprint names, among this computer and those it is already paired with.
 *  A link never connects or pairs: any text can carry one. */
export async function orcaChatLinkHost(
  fingerprint: string,
  timeoutMs = SETTLE_TIMEOUT_MS
): Promise<OrcaChatLinkHost> {
  if ((await readLocalPeerFingerprint()) === fingerprint) {
    return { kind: 'host', target: { kind: 'local' } }
  }
  const now = pairedHost(fingerprint, true)
  if (now) {
    return now
  }
  return new Promise((resolve) => {
    const finish = (host: OrcaChatLinkHost) => {
      clearTimeout(timer)
      unsubscribe()
      resolve(host)
    }
    const unsubscribe = subscribeAppStoreKeys(HOST_FIELDS, () => {
      const host = pairedHost(fingerprint, true)
      if (host) {
        finish(host)
      }
    })
    const timer = setTimeout(
      () => finish(pairedHost(fingerprint, false) ?? { kind: 'unpaired' }),
      timeoutMs
    )
  })
}
