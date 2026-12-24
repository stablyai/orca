import {
  EngineError,
  type Actor,
  type AutoStartService,
  type EngineContext,
  type Id,
  type Queryable
} from '../contracts'
import { forbid, requireWrite } from '../tickets/access'
import { refuseHeldElsewhere } from '../tickets/held-elsewhere'

export async function readAutoStart(db: Queryable): Promise<boolean> {
  const [row] = await db.query<{ enabled: boolean }>('SELECT enabled FROM auto_start_settings')
  return row?.enabled ?? false
}

export function createAutoStartService(context: EngineContext): AutoStartService {
  return {
    get: async () => ({ enabled: await readAutoStart(context.db) }),

    async set(actor, enabled) {
      const manager = actor.role === 'owner' || actor.role === 'admin'
      // An agent must not be able to let itself loose on every new ticket.
      if (!manager || (actor.kind !== 'person' && actor.kind !== 'engine')) {
        forbid('Only an owner or admin can change Auto-start')
      }
      if (typeof enabled !== 'boolean') {
        throw new EngineError('invalid', 'Auto-start is either true or false')
      }
      return context.db.transaction(async (tx) => {
        const changed = await tx.query(
          `INSERT INTO auto_start_settings AS s (enabled) VALUES ($1)
           ON CONFLICT (singleton) DO UPDATE SET enabled = excluded.enabled
             WHERE s.enabled <> excluded.enabled
           RETURNING enabled`,
          [enabled]
        )
        if (changed.length > 0) {
          await context.events.append(tx, {
            ticketId: null,
            author: actor,
            type: 'auto-start.set',
            data: { enabled }
          })
        }
        return { enabled }
      })
    }
  }
}

/** Launch: from here on the ticket starts like any other. Nothing can hold it again. */
export async function liftLaunchHold(
  context: EngineContext,
  actor: Actor,
  ticketId: Id
): Promise<void> {
  await context.db.transaction(async (tx) => {
    await requireWrite(tx, actor, ticketId, context.clock.now())
    await refuseHeldElsewhere(tx, ticketId)
    const lifted = await tx.query(
      `UPDATE tickets SET awaiting_launch = false, version = version + 1, updated_at = $2
       WHERE id = $1 AND awaiting_launch RETURNING id`,
      [ticketId, context.clock.now()]
    )
    if (lifted.length > 0) {
      await context.events.append(tx, {
        ticketId,
        author: actor,
        type: 'ticket.launched',
        data: {}
      })
    }
  })
}
