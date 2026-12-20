import { randomBytes, randomUUID } from 'node:crypto'
import {
  EngineError,
  type EngineContext,
  type Member,
  type MemberService,
  type Project,
  type Queryable,
  type Role
} from '../contracts'
import { forbid, requireManager, requireSingleLine, requireText } from './access'

const ROLES: readonly Role[] = ['owner', 'admin', 'member', 'viewer', 'cloud-runner']

type MemberRow = { id: string; name: string; role: Role }
type ProjectRow = { id: string; name: string; repo: string | null; folder: string | null }

function toMember({ id, name, role }: MemberRow): Member {
  return { id, name, role }
}

function toProject({ id, name, repo, folder }: ProjectRow): Project {
  return { id, name, repo, folder }
}

function checkRole(role: Role): void {
  if (!ROLES.includes(role)) {
    throw new EngineError('invalid', 'Unknown role')
  }
}

const REFUSALS: Record<string, string> = {
  'permission denied to create role': 'Creating logins needs CREATEROLE on the database owner',
  'your own login is managed by someone else': 'Someone else has to create your login'
}

/** The database's own refusal reads the same as ours. */
async function refusable<T>(work: Promise<T>): Promise<T> {
  try {
    return await work
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === '42501') {
      forbid(REFUSALS[error.message] ?? 'The database refused this for your role')
    }
    throw error
  }
}

async function findMember(tx: Queryable, id: string): Promise<Member> {
  const [row] = await tx.query<MemberRow>(
    'SELECT * FROM members WHERE id = $1 AND removed_at IS NULL',
    [id]
  )
  if (!row) {
    throw new EngineError('not-found', 'No such member')
  }
  return toMember(row)
}

// Locking every owner stops two changes from leaving none. Only owners may lock those rows.
async function requireAnotherOwner(tx: Queryable): Promise<void> {
  const owners = await tx.query(
    `SELECT id FROM members WHERE role = 'owner' AND removed_at IS NULL ORDER BY id FOR UPDATE`
  )
  // Only owners may lock owner rows, so an empty result is the database saying no.
  if (owners.length === 0) {
    forbid('Only an owner can change owners')
  }
  if (owners.length < 2) {
    throw new EngineError('invalid', 'The last owner cannot lose the role')
  }
}

export function createMemberService(context: EngineContext): MemberService {
  return {
    async list(actor) {
      if (actor.role === 'cloud-runner') {
        forbid('A cloud runner only sees its own tickets')
      }
      const rows = await context.db.query<MemberRow>(
        'SELECT * FROM members WHERE removed_at IS NULL ORDER BY created_at, id'
      )
      return rows.map(toMember)
    },
    async add(actor, name, role) {
      requireManager(actor)
      requireSingleLine(requireText(name, 'name'), 'name')
      checkRole(role)
      if (role === 'owner' && actor.role !== 'owner') {
        forbid('Only an owner can add an owner')
      }
      return refusable(
        context.db.transaction(async (tx) => {
          const [row] = await tx.query<MemberRow>(
            'INSERT INTO members (id, name, role, created_at) VALUES ($1, $2, $3, $4) RETURNING *',
            [randomUUID(), name, role, context.clock.now()]
          )
          const member = toMember(row)
          await context.events.append(tx, {
            ticketId: null,
            author: actor,
            type: 'member.added',
            data: { memberId: member.id, name, role }
          })
          return member
        })
      )
    },
    async setRole(actor, memberId, role) {
      requireManager(actor)
      checkRole(role)
      return refusable(
        context.db.transaction(async (tx) => {
          const current = await findMember(tx, memberId)
          if (actor.role !== 'owner' && (role === 'owner' || current.role === 'owner')) {
            forbid('Only an owner can change owners')
          }
          if (current.role === role) {
            return current
          }
          if (current.role === 'owner') {
            await requireAnotherOwner(tx)
          }
          await context.events.append(tx, {
            ticketId: null,
            author: actor,
            type: 'member.role-changed',
            data: { memberId, from: current.role, to: role }
          })
          // Last: after demoting yourself the database accepts nothing more from you.
          const rows = await tx.query('UPDATE members SET role = $2 WHERE id = $1 RETURNING id', [
            memberId,
            role
          ])
          if (rows.length === 0) {
            forbid('The database refused this for your role')
          }
          return { ...current, role }
        })
      )
    },
    async remove(actor, memberId) {
      requireManager(actor)
      if (memberId === actor.memberId) {
        throw new EngineError('invalid', 'Someone else has to remove you')
      }
      await refusable(
        context.db.transaction(async (tx) => {
          const current = await findMember(tx, memberId)
          if (current.role === 'owner') {
            if (actor.role !== 'owner') {
              forbid('Only an owner can remove an owner')
            }
            await requireAnotherOwner(tx)
          }
          await tx.query('SELECT quibo_revoke_login($1)', [memberId])
          const rows = await tx.query(
            'UPDATE members SET removed_at = $2 WHERE id = $1 RETURNING id',
            [memberId, context.clock.now()]
          )
          if (rows.length === 0) {
            forbid('The database refused this for your role')
          }
          await context.events.append(tx, {
            ticketId: null,
            author: actor,
            type: 'member.removed',
            data: { memberId, name: current.name }
          })
        })
      )
    },
    async createLogin(actor, memberId, options) {
      requireManager(actor)
      // Strict: this arrives over RPC, so only a real boolean may replace a password.
      const reset = options?.reset === true
      const hours = options?.inviteHours
      if (hours !== undefined && !(Number.isInteger(hours) && hours >= 1 && hours <= 168)) {
        throw new EngineError('invalid', 'An invite lasts between 1 and 168 whole hours')
      }
      const password = randomBytes(24).toString('base64url')
      return refusable(
        context.db.transaction(async (tx) => {
          const current = await findMember(tx, memberId)
          if (current.role === 'owner' && actor.role !== 'owner') {
            forbid('Only an owner can change owners')
          }
          if (reset) {
            await tx.query('SELECT quibo_revoke_login($1)', [memberId])
          }
          const [row] = await tx.query<{ login: string }>(
            hours === undefined
              ? 'SELECT quibo_create_login($1, $2) AS login'
              : 'SELECT quibo_create_invite($1, $2, make_interval(hours => $3::int)) AS login',
            hours === undefined ? [memberId, password] : [memberId, password, hours]
          )
          await context.events.append(tx, {
            ticketId: null,
            author: actor,
            type: 'member.login-created',
            data: { memberId, reset, invite: hours !== undefined }
          })
          return { login: row.login, password }
        })
      ).catch((error: unknown) => {
        if (error instanceof Error && 'code' in error && error.code === '23505') {
          throw new EngineError(
            'invalid',
            'This member already has a database login; pass reset to replace it'
          )
        }
        throw error
      })
    },
    async projects(actor) {
      const params: unknown[] = []
      let where = ''
      if (actor.role === 'cloud-runner') {
        params.push(actor.machineId, context.clock.now())
        where = `WHERE id IN (SELECT t.project_id FROM tickets t JOIN claims c ON c.ticket_id = t.id
          WHERE c.machine_id = $1 AND c.expires_at > $2)`
      }
      const rows = await context.db.query<ProjectRow>(
        `SELECT * FROM projects ${where} ORDER BY created_at, id`,
        params
      )
      return rows.map(toProject)
    },
    async addProject(actor, project) {
      requireManager(actor)
      requireSingleLine(requireText(project.name, 'name'), 'name')
      return context.db.transaction(async (tx) => {
        const [row] = await tx.query<ProjectRow>(
          `INSERT INTO projects (id, name, repo, folder, created_at)
           VALUES ($1, $2, $3, $4, $5) RETURNING *`,
          [randomUUID(), project.name, project.repo, project.folder, context.clock.now()]
        )
        const added = toProject(row)
        await context.events.append(tx, {
          ticketId: null,
          author: actor,
          type: 'project.added',
          data: { projectId: added.id, name: added.name }
        })
        return added
      })
    }
  }
}
