import { afterEach, expect, it, vi } from 'vitest'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { agentSessionMessagePayload } from '../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRenderItem,
  type AgentJournalThreadGoalStatus
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionAdapter } from '../../providers/structured-agent-session-adapter'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  hostTestMessage,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'
import { appendUsageLimitedTurn } from './structured-agent-session-usage-limited-turn.test-fixture'

const RESET = NOW + 60_000
let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

/** A visible Codex chat whose goal reads `status` and whose usage-limit reset has passed. */
async function dueChatWithGoal(status: AgentJournalThreadGoalStatus) {
  let clock = NOW
  const submitted: unknown[][] = []
  let continuations = async (): Promise<unknown[]> => []
  const changeThreadGoal = vi.fn<NonNullable<StructuredAgentSessionAdapter['changeThreadGoal']>>(
    async () => {
      submitted.push(await continuations())
      return { ok: true }
    }
  )
  rig = await createQueuedMessageTestRig({
    now: () => clock,
    restartable: true,
    usageLimitAutoContinue: {
      isEnabled: () => true,
      isWorkspaceAsleep: () => false,
      subscribe: () => () => {}
    },
    wrapAdapter: (scripted) => ({ ...scripted, changeThreadGoal })
  })
  const current = rig
  const { host, store } = current
  await eventually(() =>
    expect(host.collaboratorsForTests().sessions.get(SESSION)?.child?.phase).toBe('ready')
  )
  await store.setSessionTabVisibility(SESSION, true)
  const { journal } = await host.conversation(SESSION)
  const fence = store.getRecord(SESSION)!.lease.runtimeFence
  await journal.appendItem(
    { provider: 'orca', clientMessageId: 'goal' },
    {
      kind: 'status',
      text: 'Goal stopped',
      threadGoal: {
        state: 'set',
        goal: {
          objective: 'Ship it',
          status,
          tokenBudget: null,
          tokensUsed: 10,
          timeUsedSeconds: 5,
          createdAt: NOW,
          updatedAt: NOW
        }
      }
    },
    { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )
  await appendUsageLimitedTurn(journal, { fence, resetsAt: RESET })
  const cut = (await journal.reads.usageLimitCut())!
  continuations = async () => (await journal.reads.pendingSubmissions()).map(({ origin }) => origin)
  clock = RESET + 20_000
  // As Codex reports the continue: accepted, and its turn running only once turn/started lands.
  // The fake provider never answers either, so the case sets both.
  let continueState: 'accepted' | 'rejected' = 'accepted'
  let continueRuns = false
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the goal change only checks that a turn runs.
  const continueTurn = { turnId: 'continue', item: {} as AgentJournalRenderItem }
  let runningReads = 0
  journal.reads.runningTurn = async () => {
    runningReads += 1
    return continueRuns ? continueTurn : null
  }
  const submission = journal.reads.submission.bind(journal.reads)
  journal.reads.submission = async (id) => {
    const row = await submission(id)
    return row && { ...row, dispatchState: continueState }
  }
  // Each resume the accepted continue starts, so a case can await its end instead of sleeping.
  const resumes: Promise<void>[] = []
  const deps = host.usageLimitContinue['deps']
  const resume = deps.resumeStoppedGoal!
  deps.resumeStoppedGoal = (id, turnItemId) => {
    const run = resume(id, turnItemId)
    resumes.push(run)
    return run
  }
  return {
    host,
    changeThreadGoal,
    resumes,
    /** As if the user pressed Stop as the continue was accepted: no continue is left to join. */
    stopContinue: () => {
      continueState = 'rejected'
    },
    runningReads: () => runningReads,
    /** The continue's turn/started reaches the journal, after its acceptance. */
    startContinueTurn: () => {
      continueRuns = true
      return journal.appendItem(
        { provider: 'orca', clientMessageId: 'continue-started' },
        { kind: 'status', text: 'Continuing' },
        { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
    },
    submitted,
    continuations,
    clickContinue: () => {
      const fields = {
        body: agentSessionMessagePayload(hostTestMessage(NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE)),
        usageLimitContinuationOfTurnItemId: cut.turnItemId
      }
      return host.send(QUEUED_RIG_CALLER, {
        envelope: current.envelope(fields, 'agentSession.send', hostTestOperationId()),
        ...fields,
        body: hostTestMessage(NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE),
        userSend: true
      })
    }
  }
}

it('resumes a usage-limited goal once the accepted continue’s turn starts', async () => {
  const { host, changeThreadGoal, submitted, resumes, runningReads, startContinueTurn } =
    await dueChatWithGoal('usageLimited')
  await host.usageLimitContinue.tick()
  expect(resumes).toHaveLength(1)
  // Accepted but not yet running when first looked at: the goal waits for the turn.
  await vi.waitFor(() => expect(runningReads()).toBeGreaterThan(0))
  expect(changeThreadGoal).not.toHaveBeenCalled()
  await startContinueTurn()
  await Promise.all(resumes)
  expect(changeThreadGoal).toHaveBeenCalledTimes(1)
  expect(changeThreadGoal.mock.calls[0][0]).toMatchObject({
    sessionId: SESSION,
    change: { kind: 'status', status: 'active' }
  })
  // The continue message was admitted before the goal changed.
  expect(submitted).toEqual([['host']])
  await host.usageLimitContinue.tick()
  await Promise.all(resumes)
  expect(resumes).toHaveLength(1)
  expect(changeThreadGoal).toHaveBeenCalledTimes(1)
})

it('leaves a goal the user paused alone', async () => {
  const { host, changeThreadGoal, continuations, resumes } = await dueChatWithGoal('paused')
  await host.usageLimitContinue.tick()
  expect(await continuations()).toEqual(['host'])
  await Promise.all(resumes)
  expect(resumes).toHaveLength(1)
  expect(changeThreadGoal).not.toHaveBeenCalled()
})

it('changes no goal when the automatic continue is not the one accepted', async () => {
  const { host, changeThreadGoal, continuations, clickContinue, resumes } =
    await dueChatWithGoal('usageLimited')
  expect(await clickContinue()).toMatchObject({ ok: true })
  await host.usageLimitContinue.tick()
  expect(await continuations()).toEqual(['client'])
  expect(resumes).toHaveLength(0)
  expect(changeThreadGoal).not.toHaveBeenCalled()
})

it('changes no goal when the user stopped the accepted continue', async () => {
  const { host, changeThreadGoal, resumes, stopContinue } = await dueChatWithGoal('usageLimited')
  stopContinue()
  await host.usageLimitContinue.tick()
  await Promise.all(resumes)
  expect(resumes).toHaveLength(1)
  expect(changeThreadGoal).not.toHaveBeenCalled()
})
