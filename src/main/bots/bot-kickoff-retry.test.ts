import { describe, expect, it } from 'vitest'
import type { AgentJournalTurnLifecycle } from '../../shared/agent-session/journal/agent-journal-turn-lifecycle'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { nativeChatKickoffEnded } from '../../shared/bots/create/bot-first-screen'
import { botKickoffFingerprint, kickoffNeedsRetry } from './bot-kickoff-retry'

function kickoff(
  dispatch: Pick<AgentJournalSubmission, 'dispatchState' | 'reason' | 'recovered'>
): AgentJournalSubmission {
  return {
    clientMessageId: 'kickoff-1',
    fence: 1,
    payloadFingerprint: botKickoffFingerprint('session-1'),
    providerItemId: null,
    submittedAt: 1,
    resolvedAt: 2,
    ...dispatch
  }
}

function turn(state: AgentJournalTurnLifecycle['state']): AgentJournalRenderItem {
  return {
    itemId: 'turn-1',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: { kind: 'turn', turnId: 'p1', state }
  }
}

describe('a kickoff whose agent ended before acknowledging it', () => {
  it('ends setup and is sent again, while a send still owed keeps waiting', () => {
    const outlived = kickoff({
      dispatchState: 'unknown',
      reason: 'provider_exited_before_acknowledgement',
      recovered: true
    })
    const owed = kickoff({ dispatchState: 'unknown', reason: 'provider_write_outcome_unknown' })

    expect(
      nativeChatKickoffEnded({ isWorking: false, latestTurn: null, submissions: [outlived] })
    ).toBe(true)
    expect(kickoffNeedsRetry('session-1', { items: [], submissions: [outlived] })).toBe(true)

    expect(
      nativeChatKickoffEnded({ isWorking: false, latestTurn: null, submissions: [owed] })
    ).toBe(false)
    expect(kickoffNeedsRetry('session-1', { items: [], submissions: [owed] }, true)).toBe(false)
  })

  it('waits while a turn still runs, and reads an older host that omits the recovered marker', () => {
    const outlived = kickoff({
      dispatchState: 'unknown',
      reason: 'provider_exited_before_acknowledgement',
      recovered: true
    })
    const running = turn('running')
    expect(kickoffNeedsRetry('session-1', { items: [running], submissions: [outlived] })).toBe(
      false
    )
    expect(
      nativeChatKickoffEnded({
        isWorking: false,
        latestTurn: {
          itemId: running.itemId,
          observedAt: 1,
          turn: { turnId: 'p1', state: 'running' }
        },
        submissions: [outlived]
      })
    ).toBe(false)

    const restarted = kickoff({
      dispatchState: 'unknown',
      reason: 'host_restarted_before_acknowledgement'
    })
    expect(
      nativeChatKickoffEnded({ isWorking: false, latestTurn: null, submissions: [restarted] })
    ).toBe(true)
    expect(kickoffNeedsRetry('session-1', { items: [], submissions: [restarted] })).toBe(true)
  })
})
