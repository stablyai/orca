import { expect, it } from 'vitest'
import type { WorkerDockEntry } from '../../../../../../src/shared/orchestration/dock/worker-dock'
import { createMobileAgentMessageSource } from './mobile-agent-message-context'

const worker = (dispatchId: string, state: WorkerDockEntry['state']): WorkerDockEntry => ({
  id: dispatchId,
  dispatchId,
  source: 'reviewer',
  kind: 'worker',
  name: dispatchId,
  title: dispatchId,
  model: null,
  state,
  changedAt: null,
  startedAt: 0,
  reason: null,
  settlement: null,
  resultId: null,
  stoppable: false,
  ownerActionsAvailable: true
})

it('wakes only the rows of a worker whose state changed', () => {
  const source = createMobileAgentMessageSource()
  const woken = { a: 0, b: 0 }
  source.subscribeDock('dispatch:a', () => woken.a++)
  source.subscribeDock('dispatch:b', () => woken.b++)
  source.updateDock([worker('a', 'running'), worker('b', 'running')])
  woken.a = 0
  woken.b = 0
  source.updateDock([worker('a', 'idle'), worker('b', 'running')])
  expect(woken).toEqual({ a: 1, b: 0 })
})
