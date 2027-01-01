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
import { readRefusedLaunchLine, readRunAgentShellReturn } from './run-agent-shell-return'
import { BackgroundTransientFactRelay } from '../../daemon/transport/stream/daemon-background-transient-facts'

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

/** A pane whose launched Claude left the shell in front. */
function paneAtShellPrompt() {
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
  return { runtime, paneKey }
}

it.each([
  { exits: [130, 0], reported: true, ends: 'completed' },
  { exits: [0, 1], reported: false, ends: 'completed' },
  // Ctrl-Z, then a failed command: the agent may come back.
  { exits: [146, 1], reported: false, ends: 'completed' },
  { exits: [1, 0], reported: false, ends: 'dispatch_failed' },
  // Ended before this run was sent to the reused terminal.
  { exits: [1], reported: false, sentAt: SENT_AT + 1, ends: 'completed' },
  { exits: [137], reported: false, hooks: false, ends: 'dispatch_failed' },
  // Without hooks a finished run can exit 1, and an agent restarted by hand can finish after a kill.
  { exits: [1], reported: false, hooks: false, ends: 'completed' },
  { exits: [137, 0], reported: false, hooks: false, ends: 'completed' }
])(
  'judges the exit of the agent, not of a later command: $exits, reported: $reported, hooks: $hooks, sent: $sentAt',
  async ({ exits, reported, hooks = true, sentAt = SENT_AT, ends }) => {
    vi.useFakeTimers({ toFake: ['Date'], now: SENT_AT })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const { runtime, paneKey } = paneAtShellPrompt()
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
    const run = {
      ...makeRun(),
      dispatchedAt: sentAt,
      terminalPaneKey: paneKey,
      terminalPtyId: 'pty-a'
    }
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
          readRunAgentShellReturn(runtime, judged, handle, 'claude', {
            agentStatusHooksEnabled: hooks
          })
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

it('fails when the terminal dies with a proven signal during idle settling, while a closed tab or a quit shell ends as before', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: SENT_AT })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const observe = (
    exitCause: unknown,
    rows: ReturnType<AutomationRunAgentEvidence['getAgentStatusRowsForPane']> = []
  ) => {
    let waited = 0
    let reads = 0
    return createRuntimeAutomationRunTerminalObserver(
      {
        parts: {
          records: { getTerminalHandleForPaneKey: () => 'term-1' },
          input: {
            waitForTerminal: async () => {
              waited += 1
              if (waited === 1) {
                return { satisfied: true }
              }
              throw Object.assign(new Error('terminal_exited'), { terminalExitCause: exitCause })
            }
          },
          queries: {
            readTerminal: async () => {
              reads += 1
              if (reads > 2) {
                vi.setSystemTime(Date.now() + 65_000)
              }
              return { tail: ['screen'], status: reads > 1 ? 'exited' : 'running' }
            }
          },
          window: { canOpenRunTerminals: () => true }
        }
      },
      makeEvidence(rows)
    ).observeCompletion('term-1', { signal: new AbortController().signal, run: makeRun() })
  }

  expect(await observe({ kind: 'signaled', signal: 1 })).toMatchObject({
    status: 'dispatch_failed'
  })
  // A finished turn wins even if the terminal already exited.
  expect(
    await observe({ kind: 'signaled', signal: 1 }, [
      {
        agentType: 'claude',
        state: 'done',
        stateStartedAt: SENT_AT + 1,
        mainAgent: { state: 'done', stateStartedAt: SENT_AT + 1, outcome: 'success' }
      }
    ])
  ).toMatchObject({ status: 'completed', error: null })
  expect(await observe({ kind: 'operator_close' })).toMatchObject({ status: 'completed' })
  // A user closing the shell passes on its last command's status.
  expect(await observe({ kind: 'exited', exitCode: 1 })).toMatchObject({ status: 'completed' })
  expect(await observe({ kind: 'exited', exitCode: 127 })).toMatchObject({ status: 'completed' })
  expect(await observe({ kind: 'exited', exitCode: 130 })).toMatchObject({ status: 'completed' })
  expect(await observe({ kind: 'exited', exitCode: 129 })).toMatchObject({
    status: 'dispatch_failed'
  })
})

it.each([
  {
    name: 'bash, quoted path',
    command: '/nonexistent/my tools/claude-custom',
    refusal: 'bash: /nonexistent/my tools/claude-custom: No such file or directory',
    exitCode: 127
  },
  {
    name: 'zsh, quoted path',
    command: '/nonexistent/my tools/claude-custom',
    refusal: 'zsh: no such file or directory: /nonexistent/my tools/claude-custom',
    exitCode: 127
  },
  {
    name: 'sh',
    command: 'claude-custom',
    refusal: 'sh: 1: claude-custom: not found',
    exitCode: 127
  },
  {
    name: 'PowerShell',
    command: 'claude-custom',
    refusal:
      "claude-custom : The term 'claude-custom' is not recognized as the name of a cmdlet, function,",
    exitCode: 1
  },
  {
    name: 'an agent that ran and exited 1',
    command: 'claude-custom',
    refusal: "ENOENT: no such file or directory, open '/home/me/claude-custom/settings.json'",
    exitCode: 1,
    expectedCode: 'agentNoCompletion'
  },
  {
    name: 'a later command naming it',
    command: 'claude-custom',
    refusal: 'sh: 1: claude-custom: not found',
    exitCode: 127,
    later: '\x1b]133;C\x07sh: 1: claude-custom: not found\r\n\x1b]133;D;0\x07',
    expectedCode: 'agentNoCompletion'
  }
])(
  'names a launch command the shell refused in a hidden terminal: $name',
  async ({ command, refusal, exitCode, later = '', expectedCode = 'agentCommandMissing' }) => {
    vi.useFakeTimers({ toFake: ['Date'], now: SENT_AT })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const { runtime, paneKey } = paneAtShellPrompt()
    runtime.parts.ingestion.setPtyTransientFactDelegation('pty-a', true)
    const relay = new BackgroundTransientFactRelay((sessionId, fact) =>
      runtime.parts.ingestion.emitDaemonPtyTransientFact(sessionId, fact)
    )
    relay.setSessionBackground('pty-a', true)
    for (const chunk of [`\x1b]133;C\x07${refusal}\r\n\x1b]133;D;${exitCode}\x07`, later]) {
      relay.onSessionData('pty-a', chunk)
      runtime.parts.ingestion.onPtyData('pty-a', chunk, SENT_AT)
      await new Promise((settled) => setImmediate(settled))
    }
    const run = { ...makeRun(), terminalPaneKey: paneKey, terminalPtyId: 'pty-a' }
    const observed = await createRuntimeAutomationRunTerminalObserver(
      {
        parts: {
          records: runtime.parts.records,
          input: {
            waitForTerminal: async () => {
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
        readShellReturn: (judged, handle) =>
          readRunAgentShellReturn(runtime, judged, handle, 'claude', {}),
        readRefusedLaunchLine: (judged) => readRefusedLaunchLine(runtime, judged, command)
      }
    ).observeCompletion(runtime.parts.records.getTerminalHandleForPaneKey(paneKey)!, {
      signal: new AbortController().signal,
      run
    })
    expect(observed).toMatchObject({ status: 'dispatch_failed', errorCode: expectedCode })
  }
)
