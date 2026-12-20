import { isEngineError } from './engine.mjs'
import { sampleMode } from './sample-mode.mjs'

const SAMPLE = [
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
    offTrack: false,
    milestones: [{ id: 'sample-reference', title: 'Reference pages', done: 3, total: 4 }]
  }
]

const summary = ({ progress, milestones, createdAt: _createdAt, ...goal }) => ({
  ...goal,
  ...progress,
  milestones: milestones.map((milestone) => ({
    id: milestone.id,
    title: milestone.title,
    ...milestone.progress
  }))
})

/**
 * @param {import('orca/worker').OrcaWorker} orca
 * @param {ReturnType<typeof import('./engine.mjs').createEngineSource>} engine
 */
export function registerGoals(orca, engine) {
  orca.panels.handle('goals', async () => {
    if (await sampleMode(orca)) {
      return { configured: true, goals: SAMPLE, error: null, sample: true }
    }
    try {
      const client = await engine.client()
      if (!client) {
        return { configured: false, goals: [], error: null }
      }
      return { configured: true, goals: (await client.goals.list()).map(summary), error: null }
    } catch (error) {
      const message = isEngineError(error) ? error.message : 'The engine is unreachable'
      return { configured: true, goals: [], error: message }
    }
  })
}
