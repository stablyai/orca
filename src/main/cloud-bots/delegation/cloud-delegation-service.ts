// The host's Orca Cloud delegation service, installed where this host has an Orca Cloud control plane
// (desktop, headless serve and orcad alike). Without it, or with `cloud.bots` off for the team,
// `--on cloud` routes exactly as before.
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { CloudDelegationClient } from './cloud-delegation-client'
import { listOpenCloudDelegations } from './cloud-delegation-records'
import { syncCloudDelegations } from './cloud-delegation-sync'
import { delegationConsumer } from './cloud-delegation-ids'
import { CLOUD_DELEGATION_RUNTIME_CAPABILITY } from '../../../shared/orchestration/cloud-delegation-runtime-capability'

export type CloudDelegationHost = {
  /** The team's `cloud.bots` capability, from this host's Orca session. */
  enabled(): boolean
  /** Null while signed out of Orca Cloud. */
  client(): CloudDelegationClient | null
  /** The team (or 'user') this host acts for now. */
  account(): string
  installationId(): Promise<string>
  /** The team's environment for a repository (`owner/repo`); null when it has none. */
  environmentFor(slug: string): Promise<{ environmentId: string; buildId?: string } | null>
}

const ACTIVE_POLL_MS = 15_000
const ERROR_POLL_MS = 60_000

export type CloudDelegationService = {
  host: CloudDelegationHost
  consumer(): Promise<string>
  /** Runs a sync pass now (or right after the one in flight). */
  kick(): void
  dispose(): void
}

let installed: CloudDelegationService | null = null

export function getCloudDelegationService(): CloudDelegationService | null {
  return installed
}

/** Advertised while `--on cloud` delegates here: installed, and on for this host's team. */
export function cloudDelegationRuntimeCapabilities(): string[] {
  return activeCloudDelegationService() ? [CLOUD_DELEGATION_RUNTIME_CAPABILITY] : []
}

/** The service when delegation is on for this host's team; null routes `--on cloud` as before. */
export function activeCloudDelegationService(): CloudDelegationService | null {
  return installed?.host.enabled() ? installed : null
}

export function installCloudDelegationService(
  runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb' | 'notifyMessageArrived'>,
  host: CloudDelegationHost
): CloudDelegationService {
  installed?.dispose()
  let timer: ReturnType<typeof setTimeout> | null = null
  let running = false
  let again = false
  let disposed = false
  let consumer: Promise<string> | null = null
  const consumerId = (): Promise<string> => {
    consumer ??= host.installationId().then(delegationConsumer)
    return consumer
  }
  const schedule = (ms: number | null) => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    if (ms !== null && !disposed) {
      timer = setTimeout(() => void pass(), ms)
      timer.unref?.()
    }
  }
  const pass = async (): Promise<void> => {
    if (running) {
      again = true
      return
    }
    running = true
    try {
      const db = runtime.getOrchestrationDb()
      const client = host.client()
      if (listOpenCloudDelegations(db).length === 0) {
        schedule(null)
        return
      }
      // Rows wait as they are while delegation is off or signed out, and resume once it is back.
      if (!client || !host.enabled()) {
        schedule(ERROR_POLL_MS)
        return
      }
      const summary = await syncCloudDelegations({
        db,
        client,
        consumer: await consumerId(),
        account: host.account(),
        now: Date.now,
        notify: (to, type) => runtime.notifyMessageArrived(to, type)
      })
      schedule(summary.open > 0 ? ACTIVE_POLL_MS : null)
    } catch (error) {
      console.warn(
        '[cloud-delegation] sync failed:',
        error instanceof Error ? error.message : error
      )
      schedule(ERROR_POLL_MS)
    } finally {
      running = false
      if (again && !disposed) {
        again = false
        void pass()
      }
    }
  }
  const service: CloudDelegationService = {
    host,
    consumer: consumerId,
    kick: () => void pass(),
    dispose: () => {
      disposed = true
      schedule(null)
      if (installed === service) {
        installed = null
      }
    }
  }
  installed = service
  // On reconnect: whatever finished while this host was away is settled now.
  service.kick()
  return service
}
