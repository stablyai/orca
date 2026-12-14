import { describe, expect, it } from 'vitest'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import { normalizeLoadedAutomationRuns } from '../persistence/loading-store/profile-loading/normalize-loaded-state-collections'
import type { PersistedState } from '../../shared/orca-profiles/persisted-state-types'
import {
  deliverBotRunResult,
  type BotRunDeliveryDependencies,
  type BotRunResult
} from './bot-run-results'

const NOTICE =
  "This run's message was answered together with another message, so its result wasn't posted."

describe('a run answered together with another message', () => {
  it('completes: its prompt was handled in the turn that answered it', async () => {
    const completion = await deliverBotRunResult(
      {} as BotRunDeliveryDependencies,
      {
        ended: { unavailable: 'shared' }
      } as BotRunResult
    )
    expect(completion).toEqual({ status: 'completed', outputSnapshot: null, error: NOTICE })
  })

  it('reads as completed when an older build stored it as failed', () => {
    const run = {
      id: 'r1',
      automationId: 'a1',
      runNumber: 25,
      status: 'dispatch_failed',
      error: NOTICE,
      createdAt: 1,
      scheduledFor: 1
    } as AutomationRun
    const other = { ...run, id: 'r2', runNumber: 26, error: 'Could not start.' }
    let saved = false
    const runs = normalizeLoadedAutomationRuns(
      { automationRuns: [run, other] } as PersistedState,
      () => (saved = true)
    )
    expect(runs.map((r) => r.status)).toEqual(['completed', 'dispatch_failed'])
    expect(saved).toBe(true)
  })
})

describe('a run whose result goes to the owner’s Feishu DM', () => {
  const result = (sessionId: string): BotRunResult =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: deliverBotRunResult reads only these fields.
    ({
      automation: { id: 'auto-1', name: 'Nightly check', dtstart: 1 },
      run: { id: 'run-1', trigger: 'scheduled' },
      bot: { id: 'bot-scout', name: 'Scout', agent: 'claude' },
      target: { runsIn: 'chat', resultsTo: 'feishu', letBotReact: false },
      sessionId,
      ended: { outcome: 'success', message: 'All green.' }
    }) as BotRunResult

  it('skips the proactive post when the run happened in that DM, which the mirror answers', async () => {
    let posted = 0
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the deps this branch reads.
    const deps = {
      runsInOwnerDm: (sessionId: string) => sessionId === 'chat-owner-dm',
      postToFeishuOwner: async () => {
        posted += 1
        return { ok: true }
      }
    } as unknown as BotRunDeliveryDependencies

    const completion = await deliverBotRunResult(deps, result('chat-owner-dm'))
    expect(completion.error).toBeUndefined()
    expect(posted).toBe(0)
  })

  it('posts it anywhere else', async () => {
    let posted = 0
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the deps this branch reads.
    const deps = {
      runsInOwnerDm: (sessionId: string) => sessionId === 'chat-owner-dm',
      postToFeishuOwner: async () => {
        posted += 1
        return { ok: true }
      }
    } as unknown as BotRunDeliveryDependencies

    const completion = await deliverBotRunResult(deps, result('chat-elsewhere'))
    expect(completion.error).toBeUndefined()
    expect(posted).toBe(1)
  })
})
