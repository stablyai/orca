import { randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  EngineError,
  type Actor,
  type EngineContext,
  type Id,
  type Machine,
  type MachineService,
  type Queryable,
  type Role
} from '../contracts'
import { hashToken } from './authenticator'
import { ownerProofSchema, saveOwnerKey, useOwnerProof } from './owner-key'

export { createAuthenticator } from './authenticator'

type MachineRow = {
  id: string
  owner_id: string
  owner_role: Role
  name: string
  kind: Machine['kind']
  run_agents: boolean
  last_seen_at: Date | null
  last_connected_at: Date | null
  version: string | null
  secret_names: string[]
  blocked_reason: string | null
  max_concurrent: number | null
}

const SELECT_MACHINE = `SELECT m.*, o.role AS owner_role
  FROM machines m JOIN members o ON o.id = m.owner_id AND o.removed_at IS NULL AND m.removed_at IS NULL`

const registrationSchema = z.object({
  name: z.string().trim().min(1).max(100),
  kind: z.enum(['computer', 'cloud'])
})

const reportSchema = z.object({
  version: z.string().max(100).nullable().optional(),
  secretNames: z.array(z.string().max(200)).max(500).optional(),
  blockedReason: z.string().max(500).nullable().optional(),
  maxConcurrent: z.number().int().positive().max(1000).nullable().optional()
})

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) {
    throw new EngineError('invalid', z.prettifyError(result.error))
  }
  return result.data
}

function toMachine(row: MachineRow): Machine {
  return {
    id: row.id,
    ownerId: row.owner_id,
    name: row.name,
    kind: row.kind,
    runAgents: row.run_agents,
    lastSeenAt: row.last_seen_at?.toISOString() ?? null,
    lastConnectedAt: row.last_connected_at?.toISOString() ?? null,
    version: row.version,
    secretNames: row.secret_names,
    blockedReason: row.blocked_reason,
    maxConcurrent: row.max_concurrent ?? null
  }
}

async function findMachine(db: Queryable, machineId: Id, lock = false): Promise<MachineRow> {
  const [row] = await db.query<MachineRow>(
    `${SELECT_MACHINE} WHERE m.id = $1${lock ? ' FOR UPDATE OF m' : ''}`,
    [machineId]
  )
  if (!row) {
    throw new EngineError('not-found', 'No such machine')
  }
  return row
}

/** What would wait for ever once this machine is gone. */
async function onlyRunsOn(db: Queryable, machineId: Id): Promise<string[]> {
  const rows = await db.query<{ label: string }>(
    `SELECT 'workflow ' || name AS label FROM workflows WHERE runner->>'machineId' = $1
     UNION ALL
     SELECT 'ticket #' || t.number FROM ticket_overrides o JOIN tickets t ON t.id = o.ticket_id
     WHERE o.runner->>'machineId' = $1 AND t.status NOT IN ('done', 'cancelled')
     ORDER BY label`,
    [machineId]
  )
  return rows.map(({ label }) => label)
}

function assertAllowed(allowed: boolean): void {
  if (!allowed) {
    throw new EngineError('forbidden', 'Not allowed for this machine')
  }
}

const isOwnMachine = (actor: Actor, row: MachineRow): boolean =>
  actor.kind === 'person' && actor.memberId === row.owner_id

// Only people manage machines, so a leaked runner or agent token cannot mint or re-enable access.
function canManage(actor: Actor, row: MachineRow): boolean {
  if (actor.kind === 'engine' || isOwnMachine(actor, row)) {
    return true
  }
  // A token acts as the machine's owner, so an admin must not take one for an owner.
  return (
    actor.kind === 'person' &&
    (actor.role === 'owner' || (actor.role === 'admin' && row.owner_role !== 'owner'))
  )
}

export function createMachineService(context: EngineContext): MachineService {
  const record = async (
    tx: Queryable,
    actor: Actor,
    type: string,
    data: Record<string, unknown>
  ): Promise<void> => {
    await context.events.append(tx, { ticketId: null, author: actor, type, data })
  }

  return {
    async list(actor) {
      const own = actor.role === 'cloud-runner' ? actor.memberId : null
      const rows = await context.db.query<MachineRow>(
        `${SELECT_MACHINE} WHERE $1::text IS NULL OR m.owner_id = $1 ORDER BY m.created_at, m.id`,
        [own]
      )
      return rows.map(toMachine)
    },

    async get(actor, machineId) {
      const row = await findMachine(context.db, machineId)
      assertAllowed(actor.role !== 'cloud-runner' || actor.memberId === row.owner_id)
      return toMachine(row)
    },

    async register(actor, registration) {
      const { name, kind } = parse(registrationSchema, registration)
      assertAllowed(actor.kind === 'engine' || (actor.kind === 'person' && actor.role !== 'viewer'))
      assertAllowed(actor.role !== 'cloud-runner' || kind === 'cloud')
      if (!actor.memberId) {
        throw new EngineError('invalid', 'A machine needs an owning member')
      }
      const id = randomUUID()
      return context.db.transaction(async (tx) => {
        await tx.query(
          `INSERT INTO machines (id, owner_id, name, kind, run_agents, created_at)
           VALUES ($1, $2, $3, $4, false, $5)`,
          [id, actor.memberId, name, kind, context.clock.now()]
        )
        const machine = toMachine(await findMachine(tx, id))
        await record(tx, actor, 'machine.registered', { machineId: id, name, kind })
        return machine
      })
    },

    async issueToken(actor, machineId) {
      const token = `qbm_${randomBytes(32).toString('base64url')}`
      await context.db.transaction(async (tx) => {
        assertAllowed(canManage(actor, await findMachine(tx, machineId, true)))
        // Replaces any earlier token, which stops working.
        await tx.query(
          `INSERT INTO machine_tokens (machine_id, token_hash, issued_at) VALUES ($1, $2, $3)
           ON CONFLICT (machine_id) DO UPDATE
           SET token_hash = EXCLUDED.token_hash, issued_at = EXCLUDED.issued_at,
             machine_only = false`,
          [machineId, hashToken(token), context.clock.now()]
        )
        await record(tx, actor, 'machine.token-issued', { machineId })
      })
      return { token }
    },

    async revokeToken(actor, machineId) {
      await context.db.transaction(async (tx) => {
        const row = await findMachine(tx, machineId, true)
        // Revoking only removes access, so any admin may do it for a lost device.
        assertAllowed(canManage(actor, row) || (actor.kind === 'person' && actor.role === 'admin'))
        const revoked = await tx.query(
          'DELETE FROM machine_tokens WHERE machine_id = $1 RETURNING machine_id',
          [machineId]
        )
        if (revoked.length > 0) {
          await record(tx, actor, 'machine.token-revoked', { machineId })
        }
      })
    },

    async setOwnerKey(actor, machineId, publicKey) {
      const key = parse(z.string().max(200), publicKey)
      await context.db.transaction(async (tx) => {
        const row = await findMachine(tx, machineId, true)
        // Only while no agent holds this token, so an agent can never bring its own key.
        assertAllowed(isOwnMachine(actor, row) && actor.machineId === machineId)
        assertAllowed(actor.role !== 'viewer' && actor.role !== 'cloud-runner')
        await saveOwnerKey(tx, machineId, key)
        await record(tx, actor, 'machine.owner-key', { machineId })
      })
    },

    async setRunAgents(caller, machineId, on, ownerProof) {
      const runAgents = parse(z.boolean(), on)
      const proof = parse(ownerProofSchema.optional(), ownerProof)
      return context.db.transaction(async (tx) => {
        const row = await findMachine(tx, machineId, true)
        let actor = caller
        // Repeating the current state grants nothing, so the machine's own token may confirm it.
        if (row.run_agents === runAgents && actor.machineId === machineId) {
          return toMachine(row)
        }
        if (proof && !runAgents && actor.kind === 'machine' && actor.machineId === machineId) {
          await useOwnerProof(tx, machineId, proof, context.clock.now())
          actor = { ...actor, kind: 'person' }
        }
        if (actor.kind === 'machine') {
          // Turning off would make the service write a person's token where agents could read it.
          throw new EngineError(
            'forbidden',
            'This token belongs to a machine that runs agents, so it cannot change Run agents. Turn it off in Quibo on that computer, or use a token from a computer that does not run agents'
          )
        }
        assertAllowed(canManage(actor, row))
        assertAllowed(actor.kind === 'engine' || !['viewer', 'cloud-runner'].includes(actor.role))
        if (row.run_agents === runAgents) {
          return toMachine(row)
        }
        await tx.query('UPDATE machines SET run_agents = $2 WHERE id = $1', [machineId, runAgents])
        await record(tx, actor, 'machine.run-agents', { machineId, runAgents })
        if (!runAgents) {
          // Agents could read this token, so it must not come to speak for a person.
          await tx.query('UPDATE machine_tokens SET machine_only = true WHERE machine_id = $1', [
            machineId
          ])
          // Kept only while they finish, so the owner's app can still follow them.
          await tx.query(
            `DELETE FROM machine_tokens WHERE machine_id = $1
             AND NOT EXISTS (SELECT 1 FROM claims WHERE machine_id = $1 AND expires_at > $2)`,
            [machineId, context.clock.now()]
          )
        }
        return toMachine({ ...row, run_agents: runAgents })
      })
    },

    async remove(actor, machineId) {
      await context.db.transaction(async (tx) => {
        const row = await findMachine(tx, machineId, true)
        assertAllowed(actor.kind === 'person' || actor.kind === 'engine')
        assertAllowed(canManage(actor, row))
        assertAllowed(actor.kind === 'engine' || !['viewer', 'cloud-runner'].includes(actor.role))
        if (actor.machineId === machineId) {
          throw new EngineError(
            'invalid',
            'You are using this computer. Remove it from another one'
          )
        }
        const working = await tx.query(
          'SELECT 1 FROM claims WHERE machine_id = $1 AND expires_at > $2',
          [machineId, context.clock.now()]
        )
        if (working.length > 0) {
          throw new EngineError('invalid', `${row.name} is working on a ticket. Stop it first`)
        }
        const waiting = await onlyRunsOn(tx, machineId)
        if (waiting.length > 0) {
          throw new EngineError(
            'invalid',
            `Only ${row.name} may run ${waiting.join(', ')}. Change that first`
          )
        }
        await tx.query('SELECT quibo_remove_machine($1, $2)', [machineId, context.clock.now()])
        await record(tx, actor, 'machine.removed', { machineId, name: row.name })
      })
    },

    async seen(actor, machineId, report) {
      const changes = parse(reportSchema, report)
      return context.db.transaction(async (tx) => {
        const row = await findMachine(tx, machineId, true)
        assertAllowed(actor.kind === 'engine' || actor.machineId === machineId)
        const next: MachineRow = {
          ...row,
          last_seen_at: context.clock.now(),
          version: changes.version === undefined ? row.version : changes.version,
          secret_names: changes.secretNames ?? row.secret_names,
          blocked_reason:
            changes.blockedReason === undefined ? row.blocked_reason : changes.blockedReason,
          max_concurrent:
            changes.maxConcurrent === undefined ? row.max_concurrent : changes.maxConcurrent
        }
        await tx.query(
          `UPDATE machines SET last_seen_at = $2, version = $3, secret_names = $4,
           blocked_reason = $5, max_concurrent = $6 WHERE id = $1`,
          [
            machineId,
            next.last_seen_at,
            next.version,
            next.secret_names,
            next.blocked_reason,
            next.max_concurrent
          ]
        )
        // Heartbeats are not history; only a change in why it stopped claiming is.
        if (next.blocked_reason !== row.blocked_reason) {
          await record(tx, actor, 'machine.blocked', { machineId, reason: next.blocked_reason })
        }
        return toMachine(next)
      })
    }
  }
}
