import { EngineError, type Database } from '../contracts'
export { createCentralMemberService } from './central-members'
import { centralOrg, linkedOrg, refuseOtherOrg, requireSameSchema } from './link'
import { pull, pullRunAgents } from './pull'
import { push, type SyncConflict } from './push'

export { createCentralClaimService } from './central-claims'
export {
  createCentralAutoStartService,
  createCentralDefinitionService,
  createCentralWorkflowService
} from './central-definitions'
export { linkLocalDatabase } from './link'
export type { SyncConflict } from './push'

export type SyncResult = { pushed: number; conflicts: SyncConflict[]; pulled: number }

const running = new WeakMap<Database, Promise<unknown>>()

/** Pushes the outbox, then pulls. Safe to repeat after any failure. */
export function syncDatabases(local: Database, central: Database): Promise<SyncResult> {
  // One at a time per local database: two pushes would apply the same change twice.
  const next = (running.get(local) ?? Promise.resolve())
    .catch(() => {})
    .then(() => syncOnce(local, central))
  running.set(local, next)
  return next
}

async function syncOnce(local: Database, central: Database): Promise<SyncResult> {
  await requireSameSchema(local, central)
  const org = await linkedOrg(local)
  if (org === undefined) {
    throw new EngineError('invalid', 'Link the local database first')
  }
  if (org !== (await centralOrg(central))) {
    refuseOtherOrg()
  }
  const sent = await push(local, central)
  const pulled = await pull(local, central)
  await pullRunAgents(local, central)
  return { ...sent, pulled }
}

const SYNC_INTERVAL_MS = 5000

/** Syncs now and then on a timer; the returned function stops it and waits for the last one. */
export async function startPeriodicSync(
  local: Database,
  central: Database
): Promise<() => Promise<void>> {
  let failing = false
  let current: Promise<void> | undefined
  const attempt = (): Promise<void> =>
    (current ??= syncDatabases(local, central)
      .then(
        () => {
          failing = false
        },
        (error: unknown) => {
          // Only the code: driver messages can name the server.
          if (!failing) {
            const code = error instanceof Error && 'code' in error ? error.code : undefined
            // An EngineError names no server, so its message is safe to print.
            const reason = error instanceof EngineError ? error.message : String(code ?? 'unknown')
            console.error(`[sync] central sync failed (${reason})`)
          }
          failing = true
        }
      )
      .finally(() => {
        current = undefined
      }))
  await attempt()
  const timer = setInterval(() => void attempt(), SYNC_INTERVAL_MS)
  return async () => {
    clearInterval(timer)
    await current
  }
}
