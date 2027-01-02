import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { runtimeHostContactForEntry } from '#shared/remote-runtime/host-status/runtime-host-contact'
import { parseRelayedWslHostEnvironmentId } from '#shared/remote-runtime/relay/relayed-wsl-host-id'
import { relayedWslHostsSnapshot } from '#shared/remote-runtime/relay/relayed-wsl-hosts'
import { relayedWslHostUnavailable } from '@/runtime/hosts/platform/relayed-wsl-host-platform-fact'
import { readLocalPeerFingerprint } from './remote-paired-server-redirect'

/** At launch Orca loads its pairings and connects to them by itself; a link waits this long for it. */
const SETTLE_TIMEOUT_MS = 15_000

const HOST_FIELDS = [
  'runtimeEnvironments',
  'runtimeEnvironmentCatalogHydrated',
  'runtimeStatusByEnvironmentId'
] as const

type OrcaChatLinkHost =
  | { kind: 'host'; target: RuntimeClientTarget }
  | { kind: 'offline'; name: string }
  | { kind: 'unpaired' }

function settled(contact: ReturnType<typeof runtimeHostContactForEntry>): boolean {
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

function environmentHost(environmentId: string, waiting: boolean): OrcaChatLinkHost | null {
  const state = useAppStore.getState()
  const relayed = parseRelayedWslHostEnvironmentId(environmentId)
  if (relayed) {
    const view = relayedWslHostsSnapshot().get(environmentId)
    const unavailable = relayedWslHostUnavailable(environmentId, state.runtimeStatusByEnvironmentId)
    if (!unavailable) {
      return { kind: 'host', target: { kind: 'environment', environmentId } }
    }
    if (waiting && unavailable.pending) {
      return null
    }
    const machine = state.runtimeEnvironments.find((row) => row.id === relayed.pairedEnvironmentId)
    if (!machine) {
      return waiting && !state.runtimeEnvironmentCatalogHydrated ? null : { kind: 'unpaired' }
    }
    return { kind: 'offline', name: view?.distro ?? machine.name }
  }
  const paired = state.runtimeEnvironments.find((row) => row.id === environmentId)
  if (!paired) {
    return waiting && !state.runtimeEnvironmentCatalogHydrated ? null : { kind: 'unpaired' }
  }
  const contact = runtimeHostContactForEntry(state.runtimeStatusByEnvironmentId.get(paired.id))
  if (contact.verdict === 'live') {
    return { kind: 'host', target: { kind: 'environment', environmentId: paired.id } }
  }
  return waiting && !settled(contact) ? null : { kind: 'offline', name: paired.name }
}

function waitForHost(
  read: (waiting: boolean) => OrcaChatLinkHost | null,
  remainingMs: number
): Promise<OrcaChatLinkHost> {
  const now = read(true)
  if (now) {
    return Promise.resolve(now)
  }
  if (remainingMs <= 0) {
    return Promise.resolve(read(false) ?? { kind: 'unpaired' })
  }
  return new Promise((resolve) => {
    const finish = (host: OrcaChatLinkHost) => {
      clearTimeout(timer)
      unsubscribe()
      resolve(host)
    }
    const unsubscribe = subscribeAppStoreKeys(HOST_FIELDS, () => {
      const host = read(true)
      if (host) {
        finish(host)
      }
    })
    const timer = setTimeout(() => finish(read(false) ?? { kind: 'unpaired' }), remainingMs)
  })
}

export function isOrcaChatLinkEnvironmentLive(environmentId: string): boolean {
  return environmentHost(environmentId, false)?.kind === 'host'
}

/** Whether a hostless link's paired environment is already connected, without waking or connecting it. */
export function orcaChatLinkEnvironment(
  environmentId: string,
  timeoutMs = SETTLE_TIMEOUT_MS
): Promise<OrcaChatLinkHost> {
  return waitForHost((waiting) => environmentHost(environmentId, waiting), timeoutMs)
}

/** The host a link's fingerprint names, among this computer and those it is already paired with.
 *  A link never connects or pairs: any text can carry one. */
export async function orcaChatLinkHost(
  fingerprint: string,
  timeoutMs = SETTLE_TIMEOUT_MS
): Promise<OrcaChatLinkHost> {
  const deadline = Date.now() + timeoutMs
  const controller = new AbortController()
  const identityTimer = setTimeout(() => controller.abort(), Math.max(0, timeoutMs))
  let localFingerprint: string | undefined
  try {
    localFingerprint = await Promise.race([
      readLocalPeerFingerprint(controller.signal),
      new Promise<undefined>((resolve) => {
        controller.signal.addEventListener('abort', () => resolve(undefined), { once: true })
      })
    ])
  } finally {
    clearTimeout(identityTimer)
  }
  if (localFingerprint === fingerprint) {
    return { kind: 'host', target: { kind: 'local' } }
  }
  return waitForHost((waiting) => pairedHost(fingerprint, waiting), deadline - Date.now())
}
