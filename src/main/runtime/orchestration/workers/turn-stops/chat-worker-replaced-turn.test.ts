import { afterEach, expect, it } from 'vitest'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { escalateChatWorkerError } from './chat-worker-error-escalation'
import {
  createSupervisedHarness,
  disposeSupervisedHarnesses,
  WORKER
} from './chat-worker-not-found-continue.test-fixture'
import { observeChatWorkerWorking } from './chat-worker-turn-stops'

const BUSY = 'Cannot launch a new turn while another turn is active'

afterEach(disposeSupervisedHarnesses)

it.each([
  { next: 'a newer turn', replaced: true, mail: [], presence: 'working' },
  { next: 'nothing', replaced: false, mail: ['escalation'], presence: 'resting' }
])(
  'reports a failed worker turn only while no newer turn runs: followed by $next',
  async ({ replaced, mail, presence }) => {
    const h = await createSupervisedHarness()
    await h.appendRunningTurn('held')
    // One working edge: the chat never looks idle between the two turns.
    observeChatWorkerWorking(WORKER, h.deps)
    const { failure } = await h.appendFailedTurn('held', BUSY)

    const escalated = escalateChatWorkerError(failure, h.deps)
    if (replaced) {
      await h.appendRunningTurn('replacement')
    }
    await escalated

    expect(h.coordinatorMail().map(({ type }) => type)).toEqual(mail)
    expect(readWorkerPresence(h.db, h.dispatch!.id)?.presence).toBe(presence)
  }
)
