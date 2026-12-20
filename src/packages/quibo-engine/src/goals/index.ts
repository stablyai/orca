import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import {
  EngineError,
  type Actor,
  type EngineContext,
  type Goal,
  type GoalService,
  type Milestone
} from '../contracts'
import { forbid, requireSingleLine } from '../tickets/access'

const id = z.string().min(1).max(200)
const text = z.string().trim().min(1).max(500)
const amount = z.number().nonnegative().max(1e12)

const goalSchema = z.object({
  title: text,
  metric: text,
  target: amount.positive(),
  budget: amount,
  deadline: z.iso.datetime({ offset: true })
})

const milestoneSchema = z.object({ goalId: id, title: text })

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) {
    throw new EngineError('invalid', z.prettifyError(result.error))
  }
  return result.data
}

type GoalRow = {
  id: string
  title: string
  metric: string
  target: number
  current: number
  budget: number
  deadline: Date
  created_at: Date
  closed_at: Date | null
  spent: number
}

type MilestoneRow = { id: string; goal_id: string; title: string }

type LinkRow = { milestone_id: string; ticket_id: string; status: string }

const GOALS = `SELECT g.*, (
    SELECT coalesce(sum(s.amount), 0) FROM milestones m
    JOIN milestone_tickets l ON l.milestone_id = m.id
    JOIN spend s ON s.ticket_id = l.ticket_id
    WHERE m.goal_id = g.id
  ) AS spent
  FROM goals g ORDER BY g.closed_at IS NOT NULL, g.deadline, g.id`

function isOffTrack(row: GoalRow, now: Date): boolean {
  const span = row.deadline.getTime() - row.created_at.getTime()
  const passed = now.getTime() - row.created_at.getTime()
  const elapsed = span <= 0 ? 1 : Math.min(1, Math.max(0, passed / span))
  const behind = row.current / row.target < elapsed
  const overspending =
    row.budget > 0 ? row.spent / row.budget > elapsed && row.spent > 0 : row.spent > 0
  return behind || overspending
}

function progressOf(links: LinkRow[]): Goal['progress'] {
  const counted = links.filter((link) => link.status !== 'cancelled')
  return { done: counted.filter((link) => link.status === 'done').length, total: counted.length }
}

export function createGoalService(context: EngineContext): GoalService {
  // A goal carries a budget, so an agent must not set one or move cost between goals.
  const requireEditor = (actor: Actor): void => {
    const manager = actor.role === 'owner' || actor.role === 'admin'
    if (!manager || (actor.kind !== 'person' && actor.kind !== 'engine')) {
      forbid('Only an owner or admin can change goals')
    }
  }

  const load = async (): Promise<Goal[]> => {
    const { db } = context
    const [goals, milestones, links] = await Promise.all([
      db.query<GoalRow>(GOALS),
      db.query<MilestoneRow>('SELECT id, goal_id, title FROM milestones ORDER BY position'),
      db.query<LinkRow>(
        `SELECT l.milestone_id, l.ticket_id, t.status FROM milestone_tickets l
          JOIN tickets t ON t.id = l.ticket_id ORDER BY t.number, t.id`
      )
    ])
    const now = context.clock.now()
    return goals.map((row) => {
      const own = milestones.filter((milestone) => milestone.goal_id === row.id)
      const linksOf = (milestoneId: string): LinkRow[] =>
        links.filter((link) => link.milestone_id === milestoneId)
      return {
        id: row.id,
        title: row.title,
        metric: row.metric,
        target: row.target,
        current: row.current,
        budget: row.budget,
        deadline: row.deadline.toISOString(),
        createdAt: row.created_at.toISOString(),
        closedAt: row.closed_at?.toISOString() ?? null,
        spent: row.spent,
        progress: progressOf(own.flatMap((milestone) => linksOf(milestone.id))),
        offTrack: !row.closed_at && isOffTrack(row, now),
        milestones: own.map((milestone) => ({
          id: milestone.id,
          goalId: row.id,
          title: milestone.title,
          ticketIds: linksOf(milestone.id).map((link) => link.ticket_id),
          progress: progressOf(linksOf(milestone.id))
        }))
      }
    })
  }

  const requireRow = async (table: 'goals' | 'milestones' | 'tickets', rowId: string) => {
    const rows = await context.db.query(`SELECT 1 FROM ${table} WHERE id = $1`, [rowId])
    if (rows.length === 0) {
      throw new EngineError('not-found', `No such ${table.slice(0, -1)}: ${rowId}`)
    }
  }

  return {
    async list(actor) {
      if (actor.role === 'cloud-runner') {
        forbid('A cloud runner cannot read goals')
      }
      return load()
    },

    async create(actor, input) {
      requireEditor(actor)
      const goal = parse(goalSchema, input)
      requireSingleLine(goal.title, 'title')
      requireSingleLine(goal.metric, 'metric')
      const goalId = randomUUID()
      await context.db.query(
        `INSERT INTO goals (id, title, metric, target, budget, deadline, created_at)
          VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          goalId,
          goal.title,
          goal.metric,
          goal.target,
          goal.budget,
          goal.deadline,
          context.clock.now()
        ]
      )
      const created = (await load()).find((candidate) => candidate.id === goalId)
      if (!created) {
        throw new EngineError('not-found', `No such goal: ${goalId}`)
      }
      return created
    },

    async addMilestone(actor, input): Promise<Milestone> {
      requireEditor(actor)
      const { goalId, title } = parse(milestoneSchema, input)
      requireSingleLine(title, 'title')
      await requireRow('goals', goalId)
      const milestoneId = randomUUID()
      await context.db.query('INSERT INTO milestones (id, goal_id, title) VALUES ($1, $2, $3)', [
        milestoneId,
        goalId,
        title
      ])
      return { id: milestoneId, goalId, title, ticketIds: [], progress: { done: 0, total: 0 } }
    },

    async link(actor, milestoneId, ticketId) {
      requireEditor(actor)
      await requireRow('milestones', parse(id, milestoneId))
      await requireRow('tickets', parse(id, ticketId))
      await context.db.query(
        `INSERT INTO milestone_tickets (ticket_id, milestone_id) VALUES ($1, $2)
          ON CONFLICT (ticket_id) DO UPDATE SET milestone_id = excluded.milestone_id`,
        [ticketId, milestoneId]
      )
    },

    async measure(actor, goalId, current) {
      requireEditor(actor)
      await requireRow('goals', parse(id, goalId))
      await context.db.query('UPDATE goals SET current = $2 WHERE id = $1', [
        goalId,
        parse(amount, current)
      ])
    },

    async setClosed(actor, goalId, closed) {
      requireEditor(actor)
      await requireRow('goals', parse(id, goalId))
      await context.db.query(
        `UPDATE goals SET closed_at = CASE WHEN $2 THEN coalesce(closed_at, $3::timestamptz) END
          WHERE id = $1`,
        [goalId, parse(z.boolean(), closed), context.clock.now()]
      )
    }
  }
}
