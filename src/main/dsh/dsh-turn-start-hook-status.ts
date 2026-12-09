import { dshHookService } from './hook-service'

const STATUS_TTL_MS = 30_000

let cached: { at: number; installed: Promise<boolean> } | null = null

/** Whether this machine's DSH profiles load Orca's hook bridge, so a dsh turn start can reach Orca (#61718).
 *  Cached briefly: the check scans every DSH profile, and a send must not repeat it. */
export function areLocalDshHooksInstalled(now = Date.now()): Promise<boolean> {
  if (!cached || now - cached.at > STATUS_TTL_MS) {
    cached = {
      at: now,
      installed: dshHookService.getStatus().then(
        (status) => status.state === 'installed',
        () => false
      )
    }
  }
  return cached.installed
}
