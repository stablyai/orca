import { isEngineError } from './engine.mjs'
import { organisation, safeMessage } from './engine-workflows.mjs'
import { sampleMode } from './sample-mode.mjs'

export const SAMPLE_GOALS = [
  {
    id: 'sample-launch',
    title: 'Open the beta',
    metric: 'Sign-ups',
    current: 120,
    target: 500,
    spent: 64.5,
    budget: 100,
    deadline: '2027-01-31T00:00:00.000Z',
    done: 5,
    total: 9,
    closed: false,
    offTrack: true,
    milestones: [
      { id: 'sample-page', title: 'Landing page', done: 4, total: 4 },
      { id: 'sample-invites', title: 'Invite flow', done: 1, total: 5 }
    ]
  },
  {
    id: 'sample-docs',
    title: 'Document the API',
    metric: 'Endpoints documented',
    current: 30,
    target: 40,
    spent: 8,
    budget: 50,
    deadline: '2027-02-15T00:00:00.000Z',
    done: 3,
    total: 4,
    closed: false,
    offTrack: false,
    milestones: [{ id: 'sample-reference', title: 'Reference pages', done: 3, total: 4 }]
  }
]

const summary = ({ progress, milestones, createdAt: _createdAt, closedAt, ...goal }) => ({
  ...goal,
  closed: Boolean(closedAt),
  ...progress,
  milestones: milestones.map((milestone) => ({
    id: milestone.id,
    title: milestone.title,
    ...milestone.progress
  }))
})

// A declarative Select takes at most 500 options.
const MAX_TICKETS = 500

// `Number('')` is 0, so a blank field must not reach the engine as a value.
const number = (text) => (String(text ?? '').trim() === '' ? Number.NaN : Number(text))

async function apply(client, input) {
  if (input.action === 'create') {
    const day = String(input.deadline ?? '').trim()
    await client.goals.create({
      title: input.title,
      metric: input.metric,
      target: number(input.target),
      budget: number(input.budget),
      // A bare date means the whole day.
      deadline: /^\d{4}-\d{2}-\d{2}$/.test(day) ? `${day}T23:59:59Z` : day
    })
  } else if (input.action === 'addMilestone') {
    await client.goals.addMilestone({ goalId: input.goalId, title: input.title })
  } else if (input.action === 'link') {
    await client.goals.link(input.milestoneId, input.ticketId)
  } else if (input.action === 'measure') {
    await client.goals.measure(input.goalId, number(input.current))
  } else if (input.action === 'close' || input.action === 'reopen') {
    await client.goals.setClosed(input.goalId, input.action === 'close')
  } else {
    return 'Unknown action'
  }
  return null
}

/**
 * @param {import('orca/worker').OrcaWorker} orca
 * @param {ReturnType<typeof import('./engine.mjs').createEngineSource>} engine
 */
export function registerGoals(orca, engine) {
  orca.panels.handle('goals', () =>
    engine.consistent(async () => {
      if (await sampleMode(orca)) {
        return { configured: true, goals: SAMPLE_GOALS, error: null, sample: true }
      }
      try {
        const client = await engine.client()
        if (!client) {
          return { configured: false, goals: [], error: null }
        }
        const [goals, tickets] = await Promise.all([client.goals.list(), client.tickets.list()])
        return {
          configured: true,
          goals: goals.map(summary),
          organisation: await organisation(orca),
          tickets: tickets.slice(-MAX_TICKETS).map(({ id, title }) => ({ id, title })),
          error: null
        }
      } catch (error) {
        const message = isEngineError(error) ? error.message : 'The engine is unreachable'
        return { configured: true, goals: [], error: message }
      }
    })
  )

  // The engine validates the values and enforces the owner/admin role.
  orca.panels.handle('goalSave', async (input) => {
    try {
      const client = (await sampleMode(orca)) ? null : await engine.client()
      if (!client || (await organisation(orca)) !== input?.organisation) {
        return { error: 'The organisation changed. Refresh and try again.' }
      }
      return { error: await apply(client, input) }
    } catch (error) {
      return { error: safeMessage(error) }
    }
  })
}
