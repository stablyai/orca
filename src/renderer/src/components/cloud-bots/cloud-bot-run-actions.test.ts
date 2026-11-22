import { describe, expect, it } from 'vitest'
import { canFollowUpTask, publishedTaskKey } from './cloud-bot-run-actions'
import { fixtureRun } from './cloud-bots-run-fixtures'
import { TaskView } from '../../../../shared/cloud-bots/cloud-bots-run-wire'
import {
  publication,
  task as taskSample
} from '../../../../shared/cloud-bots/cloud-bots-wire-fixture-samples'

const task = TaskView.parse(taskSample)
const other = TaskView.parse({ ...taskSample, taskKey: 'update-docs', title: 'Update the docs' })

describe('publishedTaskKey', () => {
  it('is null with nothing published', () => {
    expect(publishedTaskKey(fixtureRun({ publications: [] }))).toBeNull()
  })

  it('skips a publication without a PR or in a non-open state', () => {
    const run = fixtureRun({
      publications: [
        { ...publication, prNumber: null, prUrl: null },
        { ...publication, publicationId: 'cbq_0123456789abcdef01234599', state: 'writing' }
      ]
    })
    expect(publishedTaskKey(run)).toBeNull()
  })

  it('picks the most recently updated open PR, as the connector does', () => {
    const run = fixtureRun({
      tasks: [task, other],
      publications: [
        { ...publication, updatedAt: publication.updatedAt + 10 },
        {
          ...publication,
          publicationId: 'cbq_0123456789abcdef01234599',
          taskKey: other.taskKey,
          updatedAt: publication.updatedAt + 20
        }
      ]
    })
    expect(publishedTaskKey(run)).toBe(other.taskKey)
  })
})

describe('canFollowUpTask', () => {
  const live = { phase: 'waiting_review', waitReason: 'review', publications: [publication] }

  it('offers follow-ups on the published task of a live run to an operator', () => {
    expect(canFollowUpTask(fixtureRun(live), task)).toBe(true)
  })

  it('not on a finished run, without operate, on another task, or while running', () => {
    expect(canFollowUpTask(fixtureRun({ ...live, phase: 'finished' }), task)).toBe(false)
    const reader = fixtureRun({ ...live, me: { capabilities: ['ask', 'inspect'] } })
    expect(canFollowUpTask(reader, task)).toBe(false)
    expect(canFollowUpTask(fixtureRun(live), other)).toBe(false)
    expect(canFollowUpTask(fixtureRun(live), { ...task, state: 'running' })).toBe(false)
  })
})
