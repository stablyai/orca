import { describe, expect, it } from 'vitest'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import {
  captureRunAgentTurn,
  judgeHeldRunTurn,
  runAgentTurn,
  type AutomationRunAgentEvidence
} from './automation-run-agent-evidence'
import { createRuntimeAutomationRunTerminalObserver } from './runtime-terminal-run-observer'
import type { TerminalLimitSwitchOutcome } from '../../runtime/terminal/recovery/terminal-usage-limit'
import { awaitTerminalOutcome } from '../../runtime/terminal/recovery/terminal-outcome-tracking'

const SENT_AT = 1_000_000
const HELD_MS = 30_000

function makeRun(): AutomationRun {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: observation reads only these fields.
  return {
    id: 'run-1',
    automationId: 'auto-1',
    terminalPaneKey: 'pane-1',
    dispatchedAt: SENT_AT
  } as AutomationRun
}

function makeEvidence(
  rows: ReturnType<AutomationRunAgentEvidence['getAgentStatusRowsForPane']>,
  acceptedByTurnKey: Record<number, string> = {}
): AutomationRunAgentEvidence {
  return {
    getAgentStatusRowsForPane: () => rows,
    getAcceptedReply: (_paneKey, leadTurnKey) => acceptedByTurnKey[leadTurnKey],
    subscribeStatusChanges: () => () => {},
    agentCommandsForRun: () => ['claude']
  }
}

describe('automation run observation for monitoring turns', () => {
  it('measures held duration from mainAgent.stateStartedAt rather than row.stateStartedAt', () => {
    const run = makeRun()
    const evidence = makeEvidence([
      {
        state: 'working',
        workingMode: 'monitoring',
        // Combined working state started long ago, but mainAgent only finished 5s ago.
        stateStartedAt: SENT_AT - 60_000,
        mainAgent: { state: 'done', stateStartedAt: SENT_AT + 1_000 }
      }
    ])

    expect(judgeHeldRunTurn(evidence, run, SENT_AT, SENT_AT + 6_000, HELD_MS)).toBeNull()
    expect(judgeHeldRunTurn(evidence, run, SENT_AT, SENT_AT + 1_000 + HELD_MS, HELD_MS)).toEqual({
      kind: 'completed'
    })
  })

  it('fails as interrupted when a monitoring turn ended in cancellation', () => {
    const run = makeRun()
    const evidence = makeEvidence(
      [
        {
          state: 'working',
          workingMode: 'monitoring',
          stateStartedAt: SENT_AT - 5_000,
          mainAgent: { state: 'done', outcome: 'cancellation', stateStartedAt: SENT_AT + 1_000 }
        }
      ],
      { [SENT_AT + 1_000]: 'partial answer' }
    )

    expect(judgeHeldRunTurn(evidence, run, SENT_AT, SENT_AT + 1_000 + HELD_MS, HELD_MS)).toEqual({
      kind: 'failed',
      error: 'The agent was interrupted before it finished this run.',
      errorCode: 'agentInterrupted'
    })
    expect(runAgentTurn(evidence, run, SENT_AT)).toEqual({
      doneAt: SENT_AT + 1_000,
      interrupted: true,
      reply: { text: 'partial answer', truncated: false }
    })
  })
})

it('keeps the newest finished turn when its row clears before an older login failure', () => {
  const rows = [
    {
      agentType: 'claude',
      state: 'done',
      stateStartedAt: SENT_AT + 1,
      mainAgent: {
        state: 'done',
        stateStartedAt: SENT_AT + 1,
        outcome: 'failure',
        failure: { error: 'authentication_failed', message: 'Not logged in · Please run /login' }
      }
    },
    { state: 'done', stateStartedAt: SENT_AT + 2, lastAssistantMessage: 'Finished' }
  ] satisfies Parameters<typeof makeEvidence>[0]
  const watch = captureRunAgentTurn(makeEvidence(rows), makeRun(), SENT_AT)
  rows.pop()
  expect(watch.turn()).toEqual({
    doneAt: SENT_AT + 2,
    interrupted: false,
    reply: { text: 'Finished', truncated: true }
  })
  watch.stop()
})

it("settles a terminal run by how its agent's last turn ended", async () => {
  type Rows = Parameters<typeof makeEvidence>[0]
  const ended = (at: number, mainAgent: Partial<NonNullable<Rows[number]['mainAgent']>>): Rows => [
    {
      agentType: 'claude',
      state: 'done',
      stateStartedAt: at,
      mainAgent: { state: 'done', stateStartedAt: at, ...mainAgent }
    }
  ]
  const settle = (evidence: AutomationRunAgentEvidence) =>
    createRuntimeAutomationRunTerminalObserver(
      {
        getTerminalHandleForPaneKey: () => 'term-1',
        waitForTerminal: async () => ({ satisfied: true }),
        readTerminal: async () => ({ tail: ['screen'] }),
        canOpenRunTerminals: () => true
      },
      evidence
    ).observeCompletion('term-1', { signal: new AbortController().signal, run: makeRun() })
  const limited = ended(SENT_AT + 1, {
    outcome: 'failure',
    failure: { error: 'rate_limit', message: "You've hit your limit \u00b7 resets 3pm" }
  })
  const succeeded = ended(SENT_AT + 2, { outcome: 'success' })

  expect(await settle(makeEvidence(limited))).toMatchObject({
    status: 'dispatch_failed',
    error: 'Claude stopped on an error before it finished this run.',
    providerDetail: "You've hit your limit \u00b7 resets 3pm"
  })
  expect(await settle(makeEvidence(succeeded))).toMatchObject({ status: 'completed', error: null })
  expect(await settle(makeEvidence(ended(SENT_AT + 1, { outcome: 'cancellation' })))).toMatchObject(
    { status: 'dispatch_failed', errorCode: 'agentInterrupted' }
  )

  // Another turn follows the limited one; only the account switch's own continuation is this run.
  const followedBy = (switched: TerminalLimitSwitchOutcome): AutomationRunAgentEvidence => {
    let rows = limited
    return {
      ...makeEvidence([]),
      getAgentStatusRowsForPane: () => rows,
      awaitLimitSwitch: (_paneKey, turnEndedAt) => {
        rows = succeeded
        return awaitTerminalOutcome(
          {
            stateStartedAt: turnEndedAt,
            turnEndedAt,
            superseded: true,
            promise: Promise.resolve(switched)
          },
          turnEndedAt
        )
      }
    }
  }
  expect(await settle(followedBy({ outcome: 'moved', continued: true }))).toMatchObject({
    status: 'completed',
    error: null
  })
  expect(await settle(followedBy({ outcome: 'unmoved' }))).toMatchObject({
    status: 'dispatch_failed',
    errorCode: 'agentStoppedOnError'
  })
})

it('does not complete a switched run before its restarted agent reports', async () => {
  const stop = new AbortController()
  let rows: Parameters<typeof makeEvidence>[0] = [
    {
      agentType: 'claude',
      state: 'done',
      stateStartedAt: SENT_AT + 1,
      mainAgent: {
        state: 'done',
        stateStartedAt: SENT_AT + 1,
        outcome: 'failure',
        failure: { error: 'rate_limit' }
      }
    }
  ]
  const observer = createRuntimeAutomationRunTerminalObserver(
    {
      getTerminalHandleForPaneKey: () => 'term-2',
      waitForTerminal: async () => ({ satisfied: true }),
      readTerminal: async () => ({ tail: ['screen'] }),
      canOpenRunTerminals: () => true
    },
    {
      ...makeEvidence([]),
      getAgentStatusRowsForPane: () => rows,
      awaitLimitSwitch: async () => {
        rows = []
        return { outcome: 'moved', continued: true }
      },
      agentCommandsForRun: () => {
        stop.abort()
        return ['claude']
      }
    }
  )
  await expect(
    observer.observeCompletion('term-1', { signal: stop.signal, run: makeRun() })
  ).rejects.toThrow('request_aborted')
})
