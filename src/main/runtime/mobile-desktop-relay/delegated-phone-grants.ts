import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  DELEGATED_MOBILE_DEVICE_SYNC_METHOD,
  DELEGATED_MOBILE_DEVICE_SYNC_MAX_PHONES,
  DELEGATED_MOBILE_DEVICE_SYNC_ORIGIN_RUNTIME_CAPABILITY,
  DELEGATED_MOBILE_DEVICES_RUNTIME_CAPABILITY,
  DELEGATED_RUNTIME_DEVICES_RUNTIME_CAPABILITY,
  type DelegatedPhone
} from '../../../shared/remote-runtime/pairing/delegated-mobile-device-contract'
import { RemoteRuntimeClientError } from '../../../shared/remote-runtime/remote-runtime-client-error'
import type { MobileDesktopRelayHost, MobileDesktopRelayHosts } from './mobile-desktop-relay-hosts'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { pairedDesktopInstanceId } from '../../ipc/runtime-environments/connections/paired-desktop-instance-id'
import { relayedPhoneKey, unavailable, type RelayedPhone } from './mobile-desktop-relay-link'

const SyncResultSchema = lazyZodSchema(() =>
  z.object({
    devices: z.array(z.object({ phoneKey: z.string(), deviceId: z.string(), token: z.string() }))
  })
)
const StatusCapabilitiesSchema = lazyZodSchema(() =>
  z.object({ capabilities: z.array(z.string()).optional() })
)

export type DelegatedPhoneGrant = { deviceId: string; token: string }

/** Memory-only sync outcome; recovery requires another sync. */
export type DelegatedPhoneGrants =
  | { kind: 'update-needed'; fence: string }
  | {
      kind: 'ready'
      fence: string
      grants: ReadonlyMap<string, DelegatedPhoneGrant>
      // Asked but ungranted phones wait for the next sync.
      asked: ReadonlySet<string>
      // Host-revoked tokens remain refused until the next sync.
      refused: Set<string>
      // Whether the host mints runtime children; an older one was sent phones only.
      runtimeDevices: boolean
    }

// Fences of older non-WSL peers that previously dropped scope:'runtime', so later syncs send mobile
// scope up front without revoking existing fallback children first.
const mobileFallbackFences = new Set<string>()

export async function syncDelegatedPhoneGrants(
  hosts: MobileDesktopRelayHosts,
  host: MobileDesktopRelayHost,
  phones: readonly DelegatedPhone[],
  // Runs once the server can mint phones, before the sync that may mint one goes out.
  beforeSync: () => Promise<void> = async () => {}
): Promise<DelegatedPhoneGrants> {
  const status = await hosts.call(host, 'status.get', undefined)
  if (!status.ok) {
    throw new RemoteRuntimeClientError('remote_runtime_unavailable', status.error.message)
  }
  const capabilities = StatusCapabilitiesSchema.safeParse(status.result).data?.capabilities ?? []
  if (!capabilities.includes(DELEGATED_MOBILE_DEVICES_RUNTIME_CAPABILITY)) {
    return { kind: 'update-needed', fence: host.fence }
  }
  // An older host's strict params refuse `scope`: send it phones only, never a runtime child.
  const runtimeDevices = capabilities.includes(DELEGATED_RUNTIME_DEVICES_RUNTIME_CAPABILITY)
  const sent = (
    runtimeDevices ? phones : phones.filter((phone) => phone.scope !== 'runtime')
  ).slice(0, DELEGATED_MOBILE_DEVICE_SYNC_MAX_PHONES)
  const syncOnce = async (list: readonly DelegatedPhone[]) => {
    const response = await hosts.call(
      host,
      DELEGATED_MOBILE_DEVICE_SYNC_METHOD,
      {
        phones: list,
        // Names this installation, so the host drops only its phones on a row other desktops share.
        ...(capabilities.includes(DELEGATED_MOBILE_DEVICE_SYNC_ORIGIN_RUNTIME_CAPABILITY)
          ? {
              clientInstanceId: await pairedDesktopInstanceId(
                getAppEnvironment().getPath('userData')
              )
            }
          : {})
      },
      // This desktop's own bookkeeping, run on every link open and client exit: never a person's call,
      // so it neither resets a status probe's wake allowance nor holds the host awake (E9).
      { background: true }
    )
    if (!response.ok) {
      throw new RemoteRuntimeClientError('remote_runtime_unavailable', response.error.message)
    }
    const result = SyncResultSchema.safeParse(response.result)
    if (!result.success) {
      throw new RemoteRuntimeClientError(
        'invalid_runtime_response',
        'Remote Orca runtime returned an invalid delegated device sync.'
      )
    }
    return result.data.devices
  }
  await beforeSync()
  const useMobileFallback = runtimeDevices && mobileFallbackFences.has(host.fence)
  const initialSent = useMobileFallback
    ? sent.map((phone) =>
        phone.scope === 'runtime' ? { phoneKey: phone.phoneKey, name: phone.name } : phone
      )
    : sent
  let devices = await syncOnce(initialSent)
  if (runtimeDevices && !useMobileFallback) {
    const grantedKeys = new Set(devices.map((device) => device.phoneKey))
    // A peer server on an older build drops scope:'runtime' outside WSL; fall back to a mobile
    // delegated child for those entries so relayed bot/chat interaction still works before upgrade.
    const droppedRuntime = sent.some(
      (phone) => phone.scope === 'runtime' && !grantedKeys.has(phone.phoneKey)
    )
    if (droppedRuntime) {
      mobileFallbackFences.add(host.fence)
      const fallback = sent.map((phone) =>
        phone.scope === 'runtime' && !grantedKeys.has(phone.phoneKey)
          ? { phoneKey: phone.phoneKey, name: phone.name }
          : phone
      )
      devices = await syncOnce(fallback)
    }
  }
  return {
    kind: 'ready',
    fence: host.fence,
    grants: new Map(
      devices.map((device) => [device.phoneKey, { deviceId: device.deviceId, token: device.token }])
    ),
    asked: new Set(phones.map((phone) => phone.phoneKey)),
    refused: new Set(),
    runtimeDevices
  }
}

/** The grant a relayed phone or client opens its host socket with, or why it may not. */
export function relayedGrantOf(
  grants: DelegatedPhoneGrants,
  phone: Pick<RelayedPhone, 'deviceId' | 'phoneKey' | 'delegatedScope'>
): { grant: DelegatedPhoneGrant; refused: Set<string> } {
  const runtimeClient = phone.delegatedScope === 'runtime'
  if (grants.kind === 'update-needed' || (runtimeClient && !grants.runtimeDevices)) {
    throw unavailable(
      runtimeClient
        ? 'The WSL host needs an Orca update to open its workspaces from another computer.'
        : 'The server needs an Orca update to open its workspaces from a phone.'
    )
  }
  const key = relayedPhoneKey(phone)
  const grant = grants.grants.get(key)
  if (!grant || grants.refused.has(key)) {
    throw unavailable(
      runtimeClient
        ? 'The server does not accept this computer.'
        : 'The server does not accept this phone.'
    )
  }
  return { grant, refused: grants.refused }
}
