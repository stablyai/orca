import { expect, it } from 'vitest'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { AutomationRunAgentEvidence } from './automation-run-agent-evidence'
import { createRuntimeAutomationRunTerminalObserver } from './runtime-terminal-run-observer'
import type { TerminalLimitSwitchOutcome } from '../../runtime/terminal/recovery/terminal-usage-limit'
import { awaitTerminalOutcome } from '../../runtime/terminal/recovery/terminal-outcome-tracking'

const SENT_AT = 1_000_000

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
        parts: {
          records: { getTerminalHandleForPaneKey: () => 'term-1' },
          input: { waitForTerminal: async () => ({ satisfied: true }) },
          queries: { readTerminal: async () => ({ tail: ['screen'] }) },
          window: { canOpenRunTerminals: () => true }
        }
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

it('blocks a signed-out Claude run unless the account switch continues it', async () => {
  type Rows = Parameters<typeof makeEvidence>[0]
  const turn = (at: number, mainAgent: Partial<NonNullable<Rows[number]['mainAgent']>>): Rows => [
    {
      agentType: 'claude',
      state: 'done',
      stateStartedAt: at,
      mainAgent: { state: 'done', stateStartedAt: at, ...mainAgent }
    }
  ]
  const authFailure = (message: string) =>
    turn(SENT_AT + 1, {
      outcome: 'failure',
      failure: { error: 'authentication_failed', message }
    })
  const settle = (
    evidence: AutomationRunAgentEvidence,
    waitForTerminal = async () => ({ satisfied: true })
  ) =>
    createRuntimeAutomationRunTerminalObserver(
      {
        parts: {
          records: { getTerminalHandleForPaneKey: () => 'term-1' },
          input: { waitForTerminal },
          queries: { readTerminal: async () => ({ tail: ['screen'] }) },
          window: { canOpenRunTerminals: () => true }
        }
      },
      evidence
    ).observeCompletion('term-1', { signal: new AbortController().signal, run: makeRun() })
  const expired = authFailure('Login expired \u00b7 Please run /login')

  expect(await settle(makeEvidence(expired))).toMatchObject({
    status: 'dispatch_failed',
    blockedReason: 'agent-sign-in-prompt'
  })
  const exited = Object.assign(new Error('terminal_exited'), {
    terminalExitCause: { kind: 'exited', exitCode: 1 }
  })
  expect(
    await settle(makeEvidence(expired), async () => {
      throw exited
    })
  ).toMatchObject({ status: 'dispatch_failed', blockedReason: 'agent-sign-in-prompt' })
  // An unconfirmed gateway 401 stays a provider error.
  expect(
    await settle(makeEvidence(authFailure('API Error: 401 custom gateway rejected key')))
  ).toMatchObject({ status: 'dispatch_failed', errorCode: 'agentStoppedOnError' })

  let rows = expired
  const switched: AutomationRunAgentEvidence = {
    ...makeEvidence([]),
    getAgentStatusRowsForPane: () => rows,
    awaitLimitSwitch: async () => {
      rows = turn(SENT_AT + 2, { outcome: 'success' })
      return { outcome: 'moved', continued: true }
    }
  }
  expect(await settle(switched)).toMatchObject({ status: 'completed', error: null })
})
