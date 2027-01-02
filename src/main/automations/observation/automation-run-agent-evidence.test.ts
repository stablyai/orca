import { expect, it, onTestFinished, vi } from 'vitest'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { AutomationRunAgentEvidence } from './automation-run-agent-evidence'
import { createRuntimeAutomationRunTerminalObserver } from './runtime-terminal-run-observer'
import type { TerminalLimitSwitchOutcome } from '../../runtime/terminal/recovery/terminal-usage-limit'
import { awaitTerminalOutcome } from '../../runtime/terminal/recovery/terminal-outcome-tracking'
import { registerBoundPty } from '../../runtime/terminal/layout/bind-first-pane.test-fixture'
import {
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../../runtime/terminal/layout/orca-runtime-layout-owner-start-fixture'
import { readRunAgentShellReturn } from './run-agent-shell-return'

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

it('keeps a working run open through 8 hours asleep and ends a stuck one after 6 hours awake', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'performance'], now: SENT_AT })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const settle = (finishes: boolean) => {
    let waits = 0
    return createRuntimeAutomationRunTerminalObserver(
      {
        parts: {
          records: { getTerminalHandleForPaneKey: () => 'term-1' },
          input: {
            waitForTerminal: async () => {
              waits += 1
              vi.advanceTimersByTime(waits === 2 ? 8 * 60 * 60_000 : 30_000)
              throw new Error('timeout')
            }
          },
          queries: { readTerminal: async () => ({ tail: ['screen'] }) },
          window: { canOpenRunTerminals: () => true }
        }
      },
      {
        ...makeEvidence([]),
        getAgentStatusRowsForPane: () =>
          finishes && waits > 4
            ? [{ state: 'done', stateStartedAt: SENT_AT + 1, lastAssistantMessage: 'The report.' }]
            : [{ state: 'working', stateStartedAt: SENT_AT + 1 }]
      }
    )
      .observeCompletion('term-1', { signal: new AbortController().signal, run: makeRun() })
      .then((result) => ({ ...result, waits }))
  }

  expect(await settle(true)).toMatchObject({
    status: 'completed',
    outputSnapshot: { content: 'The report.' }
  })
  // 6 hours of 30 s waits, plus the one that spanned the sleep.
  expect(await settle(false)).toMatchObject({
    status: 'dispatch_failed',
    errorCode: 'watchTimedOut',
    waits: 721
  })
})

it('never fails a healthy run whose terminal is back at its shell', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: SENT_AT })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  type Rows = Parameters<typeof makeEvidence>[0]
  const finished: Rows = [
    {
      agentType: 'claude',
      state: 'done',
      stateStartedAt: SENT_AT + 1,
      mainAgent: { state: 'done', stateStartedAt: SENT_AT + 1, outcome: 'success' },
      lastAssistantMessage: 'The report.'
    }
  ]
  const settle = (
    rowReads: readonly Rows[],
    shellReturns: readonly ('failed' | null)[]
  ): ReturnType<
    ReturnType<typeof createRuntimeAutomationRunTerminalObserver>['observeCompletion']
  > => {
    let waits = 0
    return createRuntimeAutomationRunTerminalObserver(
      {
        parts: {
          records: { getTerminalHandleForPaneKey: () => 'term-1' },
          input: {
            waitForTerminal: async () => {
              waits += 1
              vi.setSystemTime(Date.now() + 30_000)
              throw new Error('timeout')
            }
          },
          queries: { readTerminal: async () => ({ tail: ['screen'] }) },
          window: { canOpenRunTerminals: () => true }
        }
      },
      {
        ...makeEvidence([]),
        getAgentStatusRowsForPane: () => rowReads[Math.min(waits, rowReads.length - 1)],
        readShellReturn: async () => shellReturns[Math.min(waits, shellReturns.length) - 1]
      }
    ).observeCompletion('term-1', { signal: new AbortController().signal, run: makeRun() })
  }

  // The agent finished, then exited, which clears its status.
  expect(await settle([finished, []], ['failed'])).toMatchObject({
    status: 'completed',
    outputSnapshot: { content: 'The report.' }
  })
  // The shell shows between restarts of an agent that goes on to finish.
  expect(
    await settle([[], [], [], [], [], finished], ['failed', null, 'failed', null])
  ).toMatchObject({ status: 'completed' })
  expect(await settle([[]], ['failed'])).toMatchObject({
    status: 'dispatch_failed',
    errorCode: 'agentNoCompletion'
  })
})

it.each([
  { exits: [130, 0], reported: true, ends: 'completed' },
  { exits: [0, 1], reported: false, ends: 'completed' },
  // Ctrl-Z, then a failed command: the agent may come back.
  { exits: [146, 1], reported: false, ends: 'completed' },
  { exits: [1, 0], reported: false, ends: 'dispatch_failed' }
])(
  'judges the exit of the agent, not of a later command: $exits, reported: $reported',
  async ({ exits, reported, ends }) => {
    vi.useFakeTimers({ toFake: ['Date'], now: SENT_AT })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const { runtime } = setupLayoutOwnerRuntime()
    runtime.parts.ptyHost.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => 'zsh',
      confirmShellForeground: async () => true,
      supportsForegroundObservation: () => true,
      inspectProcess: async (ptyId) => ({
        foregroundProcess: 'zsh',
        hasChildProcesses: false,
        foregroundObservation: {
          ptyId,
          ptyIncarnationId: 'incarnation-a',
          authorityGeneration: 'test',
          observationEpoch: 1,
          capturedAgeMs: 0,
          verdict: 'observed',
          source: 'pty-master',
          foregroundKind: 'shell',
          processName: 'zsh',
          foregroundPgid: 33
        }
      })
    })
    const leafId = '22222222-2222-4222-8222-222222222222'
    const paneKey = `tab-a:${leafId}`
    registerBoundPty(runtime, 'pty-a', WORKTREE_ID, null, {
      tabId: 'tab-a',
      leafId,
      incarnationId: 'incarnation-a',
      agentLaunchAuthority: {
        launchToken: 'token',
        launchAgent: 'claude',
        launchConfig: { agentArgs: '', agentEnv: {} }
      }
    })
    if (reported) {
      vi.spyOn(runtime.parts.agents, 'readPaneAgentIdentity').mockReturnValue({
        status: {
          paneKey,
          state: 'done',
          prompt: '',
          agentType: 'claude',
          connectionId: null,
          receivedAt: SENT_AT,
          stateStartedAt: SENT_AT
        },
        ended: true
      })
    }
    for (const exit of exits) {
      runtime.parts.ingestion.onPtyData(
        'pty-a',
        `\x1b]133;C\x07output\r\n\x1b]133;D;${exit}\x07`,
        SENT_AT
      )
      await new Promise((settled) => setImmediate(settled))
    }

    const finished: Parameters<typeof makeEvidence>[0] = [
      { state: 'done', stateStartedAt: SENT_AT + 1, lastAssistantMessage: 'The report.' }
    ]
    const run = { ...makeRun(), terminalPaneKey: paneKey, terminalPtyId: 'pty-a' }
    let waits = 0
    const observed = await createRuntimeAutomationRunTerminalObserver(
      {
        parts: {
          records: runtime.parts.records,
          input: {
            waitForTerminal: async () => {
              waits += 1
              vi.setSystemTime(Date.now() + 30_000)
              throw new Error('timeout')
            }
          },
          queries: { readTerminal: async () => ({ tail: ['screen'] }) },
          window: { canOpenRunTerminals: () => true }
        }
      },
      {
        ...makeEvidence([]),
        // Only a run still waiting sees the agent's report.
        getAgentStatusRowsForPane: () => (waits > 4 ? finished : []),
        readShellReturn: (judged, handle) =>
          readRunAgentShellReturn(runtime, judged, handle, 'claude', {})
      }
    ).observeCompletion(runtime.parts.records.getTerminalHandleForPaneKey(paneKey)!, {
      signal: new AbortController().signal,
      run
    })
    expect(observed).toMatchObject(
      ends === 'completed'
        ? { status: 'completed', outputSnapshot: { content: 'The report.' } }
        : { status: 'dispatch_failed', errorCode: 'agentNoCompletion' }
    )
  }
)

it('codes blocked prompts and process exits without changing stored text or unknown-prompt safety', async () => {
  const observe = (
    waitForTerminal: () => Promise<{ satisfied: boolean; blockedReason?: string }>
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
      makeEvidence([])
    ).observeCompletion('term-1', { signal: new AbortController().signal, run: makeRun() })

  expect(
    await observe(async () => ({ satisfied: false, blockedReason: 'codex-trust-workspace' }))
  ).toMatchObject({
    status: 'dispatch_failed',
    blockedReason: 'codex-trust-workspace',
    error: 'Automation agent is blocked: codex-trust-workspace.',
    errorCode: 'agentBlockedTrust'
  })
  expect(
    await observe(async () => ({ satisfied: false, blockedReason: 'agent-hooks-review-prompt' }))
  ).toMatchObject({
    status: 'dispatch_failed',
    blockedReason: 'agent-hooks-review-prompt',
    errorCode: 'hooksReviewBlocked'
  })
  const unknown = await observe(async () => ({
    satisfied: false,
    blockedReason: 'future-custom-prompt'
  }))
  expect(unknown).toMatchObject({
    status: 'dispatch_failed',
    blockedReason: 'future-custom-prompt',
    error: 'Automation agent is blocked: future-custom-prompt.'
  })
  expect(unknown.errorCode).toBeUndefined()

  const exitErr = (cause: unknown) =>
    Object.assign(new Error('terminal_exited'), { terminalExitCause: cause })
  expect(
    await observe(async () => {
      throw exitErr({ kind: 'exited', exitCode: 2 })
    })
  ).toMatchObject({ status: 'dispatch_failed', errorCode: 'terminalExitedNonzero' })
  expect(
    await observe(async () => {
      throw exitErr({ kind: 'signaled', signal: 'SIGTERM' })
    })
  ).toMatchObject({ status: 'dispatch_failed', errorCode: 'terminalSignaled' })
})
