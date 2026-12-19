import { randomUUID } from 'node:crypto'
import {
  EngineError,
  type EngineContext,
  type Member,
  type MemberService,
  type Project,
  type Role
} from '../contracts'
import { forbid, requireManager, requireText } from './access'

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

export function createMemberService(context: EngineContext): MemberService {
  return {
    async list(actor) {
      if (actor.role === 'cloud-runner') {
        forbid('A cloud runner only sees its own tickets')
      }
      const rows = await context.db.query<MemberRow>(
        'SELECT * FROM members ORDER BY created_at, id'
      )
      return rows.map(toMember)
    },
    async add(actor, name, role) {
      requireManager(actor)
      requireText(name, 'name')
      checkRole(role)
      if (role === 'owner' && actor.role !== 'owner') {
        forbid('Only an owner can add an owner')
      }
      return context.db.transaction(async (tx) => {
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
    },
    async setRole(actor, memberId, role) {
      requireManager(actor)
      checkRole(role)
      return context.db.transaction(async (tx) => {
        // Locking every owner stops two demotions from leaving none.
        const rows = await tx.query<MemberRow>(
          `SELECT * FROM members WHERE role = 'owner' OR id = $1 ORDER BY id FOR UPDATE`,
          [memberId]
        )
        const current = rows.map(toMember).find((member) => member.id === memberId)
        if (!current) {
          throw new EngineError('not-found', 'No such member')
        }
        if (actor.role !== 'owner' && (role === 'owner' || current.role === 'owner')) {
          forbid('Only an owner can change owners')
        }
        if (current.role === role) {
          return current
        }
        if (current.role === 'owner' && rows.filter((row) => row.role === 'owner').length < 2) {
          throw new EngineError('invalid', 'The last owner cannot lose the role')
        }
        await tx.query('UPDATE members SET role = $2 WHERE id = $1', [memberId, role])
        await context.events.append(tx, {
          ticketId: null,
          author: actor,
          type: 'member.role-changed',
          data: { memberId, from: current.role, to: role }
        })
        return { ...current, role }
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
      requireText(project.name, 'name')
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
