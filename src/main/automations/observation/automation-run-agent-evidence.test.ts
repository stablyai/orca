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
import { readRunAgentShellReturn, readRunLaunchCommandOutput } from './run-agent-shell-return'
import { BackgroundTransientFactRelay } from '../../daemon/transport/stream/daemon-background-transient-facts'
import { extractExecutableToken } from '#shared/agent-launch/installation/managed-agent-command-token'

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

it('fails when the terminal dies with a proven signal during idle settling, while unproven exits keep waiting', async () => {
  const realSetTimeout = globalThis.setTimeout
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
    const controller = new AbortController()
    const promise = createRuntimeAutomationRunTerminalObserver(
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
    ).observeCompletion('term-1', { signal: controller.signal, run: makeRun() })
    return { promise, controller, reads: () => reads }
  }

  expect(await observe({ kind: 'signaled', signal: 1 }).promise).toMatchObject({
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
    ]).promise
  ).toMatchObject({ status: 'completed', error: null })
  // An unproven exit (operator close) does not fail and does not fall through to 2-minute completion.
  const unproven = observe({ kind: 'operator_close' })
  await new Promise((resolve) => realSetTimeout(resolve, 2_200))
  unproven.controller.abort()
  await expect(unproven.promise).rejects.toThrow('request_aborted')
})

it.each([
  {
    name: 'quoted missing override path in a backgrounded terminal',
    override: '"/nonexistent/my tools/claude-custom" --flag',
    output: 'bash: /nonexistent/my tools/claude-custom: No such file or directory\r\n',
    laterCommand: false,
    expectedCode: 'agentCommandMissing'
  },
  {
    name: 'substring-only name mismatch falls back to generic failure',
    override: '"/nonexistent/my tools/claude-custom"',
    output: 'bash: /nonexistent/my tools/claude-custom-2: No such file or directory\r\n',
    laterCommand: false,
    expectedCode: 'agentNoCompletion'
  },
  {
    name: 'later command output after launch retirement is ignored',
    override: '"/nonexistent/my tools/claude-custom"',
    output: 'other error\r\n',
    laterCommand: true,
    expectedCode: 'agentNoCompletion'
  }
])(
  'classifies missing launch command in a hidden terminal: $name',
  async ({ override, output, laterCommand, expectedCode }) => {
    vi.useFakeTimers({ toFake: ['Date'], now: SENT_AT })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const { runtime } = setupLayoutOwnerRuntime()
    runtime.parts.ptyHost.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => 'bash',
      confirmShellForeground: async () => true,
      supportsForegroundObservation: () => true,
      inspectProcess: async (ptyId) => ({
        foregroundProcess: 'bash',
        hasChildProcesses: false,
        foregroundObservation: {
          ptyId,
          ptyIncarnationId: 'incarnation-b',
          authorityGeneration: 'test',
          observationEpoch: 1,
          capturedAgeMs: 0,
          verdict: 'observed',
          source: 'pty-master',
          foregroundKind: 'shell',
          processName: 'bash',
          foregroundPgid: 44
        }
      })
    })
    const leafId = '33333333-3333-4333-8333-333333333333'
    const paneKey = `tab-b:${leafId}`
    registerBoundPty(runtime, 'pty-b', WORKTREE_ID, null, {
      tabId: 'tab-b',
      leafId,
      incarnationId: 'incarnation-b',
      agentLaunchAuthority: {
        launchToken: 'token-b',
        launchAgent: 'claude',
        launchConfig: { agentArgs: '', agentEnv: {} }
      }
    })
    runtime.parts.ingestion.setPtyTransientFactDelegation('pty-b', true)
    const relay = new BackgroundTransientFactRelay((sessionId, fact) =>
      runtime.parts.ingestion.emitDaemonPtyTransientFact(sessionId, fact)
    )
    relay.setSessionBackground('pty-b', true)
    const chunk = `\x1b]133;C\x07${output}\x1b]133;D;127\x07`
    relay.onSessionData('pty-b', chunk)
    runtime.parts.ingestion.onPtyData('pty-b', chunk, SENT_AT)
    await new Promise((settled) => setImmediate(settled))
    if (laterCommand) {
      const follow = `\x1b]133;C\x07bash: /nonexistent/my tools/claude-custom: No such file or directory\r\n\x1b]133;D;0\x07`
      relay.onSessionData('pty-b', follow)
      runtime.parts.ingestion.onPtyData('pty-b', follow, SENT_AT + 1)
      await new Promise((settled) => setImmediate(settled))
    }

    const run = { ...makeRun(), terminalPaneKey: paneKey, terminalPtyId: 'pty-b' }
    const token = extractExecutableToken(override)!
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
        agentCommandsForRun: () => [token, 'claude'],
        readShellReturn: (judged, handle) =>
          readRunAgentShellReturn(runtime, judged, handle, 'claude', {}),
        readLaunchOutput: (judged, handle) => readRunLaunchCommandOutput(runtime, judged, handle)
      }
    ).observeCompletion(runtime.parts.records.getTerminalHandleForPaneKey(paneKey)!, {
      signal: new AbortController().signal,
      run
    })
    expect(observed).toMatchObject({ status: 'dispatch_failed', errorCode: expectedCode })
  }
)

it.each([
  { agent: 'minimax-code' as const, exit: 137, ends: 'dispatch_failed' },
  { agent: 'minimax-code' as const, exit: 1, ends: 'completed' },
  { agent: 'claude' as const, exit: 137, ends: 'dispatch_failed' },
  { agent: 'claude' as const, exit: 1, ends: 'completed' }
])(
  'fails hookless runs on signal exit 137 but not plain exit 1: $agent exit $exit',
  async ({ agent, exit, ends }) => {
    vi.useFakeTimers({ toFake: ['Date'], now: SENT_AT })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const { runtime } = setupLayoutOwnerRuntime()
    runtime.parts.ptyHost.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => 'bash',
      confirmShellForeground: async () => true,
      supportsForegroundObservation: () => true,
      inspectProcess: async (ptyId) => ({
        foregroundProcess: 'bash',
        hasChildProcesses: false,
        foregroundObservation: {
          ptyId,
          ptyIncarnationId: 'incarnation-c',
          authorityGeneration: 'test',
          observationEpoch: 1,
          capturedAgeMs: 0,
          verdict: 'observed',
          source: 'pty-master',
          foregroundKind: 'shell',
          processName: 'bash',
          foregroundPgid: 55
        }
      })
    })
    const leafId = '44444444-4444-4444-8444-444444444444'
    const paneKey = `tab-c:${leafId}`
    registerBoundPty(runtime, 'pty-c', WORKTREE_ID, null, {
      tabId: 'tab-c',
      leafId,
      incarnationId: 'incarnation-c',
      agentLaunchAuthority: {
        launchToken: 'token-c',
        launchAgent: agent,
        launchConfig: { agentArgs: '', agentEnv: {} }
      }
    })
    runtime.parts.ingestion.onPtyData(
      'pty-c',
      `\x1b]133;C\x07output\r\n\x1b]133;D;${exit}\x07`,
      SENT_AT
    )
    await new Promise((settled) => setImmediate(settled))

    const finished: Parameters<typeof makeEvidence>[0] = [
      { state: 'done', stateStartedAt: SENT_AT + 1, lastAssistantMessage: 'Done.' }
    ]
    const run = { ...makeRun(), terminalPaneKey: paneKey, terminalPtyId: 'pty-c' }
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
        getAgentStatusRowsForPane: () => (waits > 4 ? finished : []),
        readShellReturn: (judged, handle) =>
          readRunAgentShellReturn(runtime, judged, handle, agent, {
            agentStatusHooksEnabled: false
          })
      }
    ).observeCompletion(runtime.parts.records.getTerminalHandleForPaneKey(paneKey)!, {
      signal: new AbortController().signal,
      run
    })
    expect(observed).toMatchObject(
      ends === 'completed'
        ? { status: 'completed' }
        : { status: 'dispatch_failed', errorCode: 'agentNoCompletion' }
    )
  }
)
