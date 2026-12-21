import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  getPreferredPairingOffer,
  type KnownRuntimeEnvironment
} from '../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  DELEGATED_MOBILE_DEVICE_SYNC_METHOD,
  DELEGATED_MOBILE_DEVICE_SYNC_ORIGIN_RUNTIME_CAPABILITY,
  DELEGATED_MOBILE_DEVICES_RUNTIME_CAPABILITY
} from '../../../shared/remote-runtime/pairing/delegated-mobile-device-contract'
import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { RemoteRuntimeClientError } from '../../../shared/remote-runtime/remote-runtime-client-error'
import { sendRemoteRuntimeRequestOnSocket } from '../../../shared/remote-runtime/requests/remote-runtime-request-socket'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { pairedDesktopInstanceId } from '../../ipc/runtime-environments/connections/paired-desktop-instance-id'
import { readRelayedPhoneServerIds } from './relayed-phone-servers'

const FILE_NAME = 'relayed-phone-revocations.json'
const FIRST_RETRY_MS = 1_000
const MAX_RETRY_MS = 5 * 60_000
const CALL_TIMEOUT_MS = 15_000
/** A removed server that never returns is left to its owner: its pairing is not kept forever. */
export const REMOVED_SERVER_REVOCATION_LIFETIME_MS = 30 * 24 * 60 * 60_000

const RemovedPairingSchema = lazyZodSchema(() =>
  z.object({
    endpoint: z.string().min(1),
    deviceToken: z.string().min(1),
    publicKeyB64: z.string().min(1),
    pairedDeviceId: z.string().min(1).optional()
  })
)
const PendingRevocationsSchema = lazyZodSchema(() =>
  z.array(
    z.object({
      environmentId: z.string().min(1),
      removedAt: z.number(),
      pairing: RemovedPairingSchema
    })
  )
)
const StatusCapabilitiesSchema = lazyZodSchema(() =>
  z.object({ capabilities: z.array(z.string()).optional() })
)

type RemovedPairing = z.infer<typeof RemovedPairingSchema>
type PendingRevocation = { environmentId: string; removedAt: number; pairing: RemovedPairing }

export type RemovedServerPhoneRevocations = {
  /** A saved server was removed. If it may hold this computer's relayed phones, they are dropped
   *  there: now, or once it is back. */
  add: (environment: KnownRuntimeEnvironment) => Promise<void>
  stop: () => void
}

/** Removing a saved server deletes the pairing that could drop the phones this computer relayed to
 *  it. The pairing is kept here, beside the registry it came from, until that server has dropped
 *  them: an unreachable one is retried with backoff, across restarts, for a bounded time. */
export function createRemovedServerPhoneRevocations(deps: {
  userDataPath: string
  /** Whether a saved server is still that host. Its own roster then covers the host, and an empty
   *  one sent for the removed record would drop the phones it minted since. */
  isHostSaved: (hostPublicKeyB64: string) => Promise<boolean>
  call?: (
    pairing: RemovedPairing,
    method: string,
    params: unknown
  ) => Promise<RuntimeRpcResponse<unknown>>
  now?: () => number
}): RemovedServerPhoneRevocations {
  const path = join(deps.userDataPath, FILE_NAME)
  const now = deps.now ?? Date.now
  // The removed record is gone from the registry, so its own pairing is dialed directly.
  const call =
    deps.call ??
    ((pairing, method, params) =>
      sendRemoteRuntimeRequestOnSocket<unknown>(
        pairedRuntimeConnectionFromOffer(pairing),
        method,
        params,
        CALL_TIMEOUT_MS
      ))
  const pending = new Map<string, PendingRevocation>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  let stopped = false
  let writes: Promise<void> = Promise.resolve()

  const save = (): Promise<void> => {
    writes = writes
      .then(() =>
        writeFileDurable(
          durableWriteTempPath(path),
          path,
          JSON.stringify([...pending.values()]),
          0o600
        )
      )
      .catch((error: unknown) => {
        console.warn('[mobile-relay] Could not save the removed servers holding phones:', error)
      })
    return writes
  }

  const revoke = async (entry: PendingRevocation): Promise<'done' | 'retry'> => {
    if (now() - entry.removedAt > REMOVED_SERVER_REVOCATION_LIFETIME_MS) {
      console.warn(
        `[mobile-relay] Removed server ${entry.environmentId} never came back to drop its relayed phones. Revoke this computer's pairing on that server.`
      )
      return 'done'
    }
    if (await deps.isHostSaved(entry.pairing.publicKeyB64)) {
      return 'done'
    }
    const status = await call(entry.pairing, 'status.get', undefined)
    if (!status.ok) {
      return 'retry'
    }
    const capabilities = StatusCapabilitiesSchema.safeParse(status.result).data?.capabilities ?? []
    // An older server never minted a phone.
    if (!capabilities.includes(DELEGATED_MOBILE_DEVICES_RUNTIME_CAPABILITY)) {
      return 'done'
    }
    const response = await call(entry.pairing, DELEGATED_MOBILE_DEVICE_SYNC_METHOD, {
      phones: [],
      ...(capabilities.includes(DELEGATED_MOBILE_DEVICE_SYNC_ORIGIN_RUNTIME_CAPABILITY)
        ? {
            clientInstanceId: await pairedDesktopInstanceId(getAppEnvironment().getPath('userData'))
          }
        : {})
    })
    return response.ok ? 'done' : 'retry'
  }

  const attempt = async (environmentId: string, delayMs: number): Promise<void> => {
    const entry = pending.get(environmentId)
    if (!entry || stopped) {
      return
    }
    let outcome: 'done' | 'retry'
    try {
      outcome = await revoke(entry)
    } catch (error) {
      // The server revoked this pairing itself: its phones went with it.
      outcome =
        error instanceof RemoteRuntimeClientError && error.code === 'unauthorized'
          ? 'done'
          : 'retry'
    }
    if (stopped || pending.get(environmentId) !== entry) {
      return
    }
    if (outcome === 'done') {
      pending.delete(environmentId)
      await save()
      return
    }
    const nextMs = Math.min(Math.max(FIRST_RETRY_MS, delayMs * 2), MAX_RETRY_MS)
    const timer = setTimeout(() => void attempt(environmentId, nextMs), nextMs)
    timer.unref?.()
    timers.set(environmentId, timer)
  }

  const loaded = readPending(path).then((entries) => {
    if (stopped) {
      return
    }
    for (const entry of entries) {
      pending.set(entry.environmentId, entry)
      void attempt(entry.environmentId, 0)
    }
  })

  return {
    add: async (environment) => {
      await loaded
      // A server that never held one of this computer's phones is never sent anything.
      if (stopped || !(await readRelayedPhoneServerIds(deps.userDataPath)).has(environment.id)) {
        return
      }
      const { endpoint, deviceToken, publicKeyB64, pairedDeviceId } =
        getPreferredPairingOffer(environment)
      clearTimeout(timers.get(environment.id))
      pending.set(environment.id, {
        environmentId: environment.id,
        removedAt: now(),
        pairing: {
          endpoint,
          deviceToken,
          publicKeyB64,
          ...(pairedDeviceId ? { pairedDeviceId } : {})
        }
      })
      await save()
      void attempt(environment.id, 0)
    },
    stop: () => {
      stopped = true
      for (const timer of timers.values()) {
        clearTimeout(timer)
      }
      timers.clear()
    }
  }
}

async function readPending(path: string): Promise<PendingRevocation[]> {
  try {
    return PendingRevocationsSchema.parse(JSON.parse(await readFile(path, 'utf8')))
  } catch {
    return []
  }
}
