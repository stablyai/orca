import { afterEach, expect, it, vi } from 'vitest'
import { PluginHookDeniedError } from '../../../../plugins/hooks/plugin-hook-dispatch'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { assertAgentPromptPermissionSafe } from '../../../terminal/input/agent-prompt-permission-hold'
import { AgentPromptActivities } from '../../../terminal/input/agent-prompt-activities'
import { AgentPromptLifecycles } from '../../../terminal/input/agent-prompt-lifecycles'
import {
  deliverTerminalAgentLaunchPrompt,
  type TerminalPromptRuntime
} from './agent-launch-terminal-prompt'

const nextRealTick = setImmediate

/** Runs the fake clock until `work` settles; the runtime loads its wait code lazily, in real time. */
async function settle<T>(work: Promise<T>): Promise<T> {
  let settled = false
  void work.finally(() => (settled = true)).catch(() => {})
  while (!settled) {
    await vi.advanceTimersByTimeAsync(50)
    await new Promise((resolve) => nextRealTick(resolve))
  }
  return work
}

afterEach(() => {
  vi.useRealTimers()
})

function refusePermission(source: 'title' | 'hook' | 'screen' | 'cleared'): void {
  const lifecycles = new AgentPromptLifecycles({
    classifyTitle: () => null,
    getTitleDisplayClear: () => null
  })
  const oldDialog = 1_000
  const hookAt = oldDialog + 60_000
  const activities = new AgentPromptActivities(
    {
      assertHandleTargetsPty: () => {},
      getPty: () => undefined,
      getOutputSequence: () => 1,
      getLifecycleGeneration: () => 1,
      getTitleDisplayClear: () => null,
      getFreshStatus: () =>
        source === 'hook'
          ? {
              status: 'permission',
              updatedAt: hookAt,
              stateStartedAt: hookAt,
              mainAgentWorkingStartedAt: null,
              mainAgentRestedAt: null
            }
          : null,
      readWaitText: () => '',
      readInputs: () => ({
        lifecycle: lifecycles.get('pty'),
        terminal: {
          title: null,
          titleStatus: null,
          titleStatusIsLive: false,
          waitBlockedAt: oldDialog,
          waitText:
            'Do you trust the contents of this project?\n> Yes, I trust this folder\n  No, exit'
        }
      })
    },
    lifecycles
  )
  if (source === 'title' || source === 'cleared') {
    lifecycles.record('pty', 'permission')
    if (source === 'cleared') {
      lifecycles.record('pty', 'idle')
    }
  }
  const current = activities.read('pane', 'pty')
  assertAgentPromptPermissionSafe({ ...current, permissionSequence: 0 }, current)
}

it.each([
  ['send_permission_title', 'title'],
  ['send_permission_hook', 'hook'],
  ['send_permission_screen', 'screen'],
  ['send_permission', 'cleared']
] as const)('reports %s with older dialog text', async (reason, source) => {
  await expectHold(reason, () => refusePermission(source))
})

it.each([
  ['send_not_writable', 'terminal_not_writable'],
  ['send_not_writable', 'terminal_not_found'],
  ['launch_binding', 'terminal_handle_stale'],
  ['send_failed', 'request_aborted'],
  ['send_failed', 'runtime_unavailable'],
  ['send_failed', 'terminal_not_writable: detail']
])('reports %s for %s', async (reason, code) => {
  await expectHold(reason, () => {
    throw new Error(code)
  })
})

it('reports a plugin denial without its details', async () => {
  await expectHold('send_plugin_denied', () => {
    throw new PluginHookDeniedError('agent.prompt.before', 'private', 'private')
  })
})

it('keeps a failure after Enter unconfirmed even when the terminal disappears', async () => {
  await expectHold(
    'send_after_enter',
    () => {
      throw new Error('terminal_not_writable')
    },
    true
  )
})

async function expectHold(reason: string, fail: () => void, entered = false): Promise<void> {
  const unexpected = (): never => {
    throw new Error('Unexpected terminal operation')
  }
  const input: TerminalPromptRuntime['parts']['input'] = {
    sendTerminal: unexpected,
    waitForTerminal: async () => ({
      handle: 'pane',
      condition: 'tui-idle',
      satisfied: true,
      status: 'running',
      exitCode: null
    }),
    sendTerminalAgentPrompt: async (_handle, _text, options) => {
      if (entered) {
        options.onSubmitWritten?.()
      }
      fail()
      throw new Error('expected a refusal')
    }
  }
  const runtime: TerminalPromptRuntime = {
    parts: {
      input,
      agents: {
        launchedAgentHostProvesAgent: unexpected,
        launchedAgentHostProvesShellAlone: unexpected,
        launchedAgentTerminalIdentity: unexpected,
        readLaunchedAgentForeground: unexpected
      },
      output: {
        subscribeToTerminalData: unexpected,
        readExitedLaunchOutput: unexpected,
        readRecentTerminalOutput: unexpected
      },
      queries: { readTerminal: unexpected },
      records: { getTerminalPtyIdForHandle: unexpected },
      ptyHost: { getPtyLivenessVerdict: unexpected },
      startupPrompts: { waitForFreshWorkerComposer: unexpected },
      resume: { wakeSleptAgentHandle: unexpected }
    }
  }
  const holds: string[] = []
  const accepted = await deliverTerminalAgentLaunchPrompt({
    runtime,
    handle: 'pane',
    agent: 'claude',
    freshLaunch: false,
    text: 'continue',
    onHold: (hold) => holds.push(hold)
  })
  expect(accepted).toBe(false)
  expect(holds).toEqual([reason])
}

function openFreshClaudeLaunch() {
  const runtime = new OrcaRuntimeService()
  const writes: string[] = []
  const { records } = runtime.parts
  runtime.parts.ptyHost.setPtyController({
    write: (_ptyId: string, data: string) => {
      writes.push(data)
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => 'claude',
    supportsForegroundObservation: () => true,
    inspectProcess: async () => ({
      foregroundProcess: 'claude',
      hasChildProcesses: true,
      foregroundObservation: {
        ptyId: 'pty-claude',
        ptyIncarnationId: 'inc-1',
        authorityGeneration: 'gen-1',
        observationEpoch: 1,
        capturedAgeMs: 0,
        verdict: 'observed',
        source: 'pty-master',
        foregroundKind: 'non-shell',
        processName: 'claude',
        foregroundPgid: 100
      }
    }),
    getSize: () => ({ cols: 100, rows: 30 })
  })
  runtime.parts.registry.registerPty('pty-claude', 'wt-claude')
  const pty = records.ptysById.get('pty-claude')!
  pty.launchAgent = 'claude'
  records.terminalIdentity.setPtyIncarnationId(pty, 'inc-1')
  records.issuePtyHandle(pty)
  const [handle = ''] = records.handles.keys()
  return {
    runtime,
    handle,
    writes,
    feed: (chunk: string) => runtime.parts.ingestion.onPtyData('pty-claude', chunk, Date.now()),
    close: () => runtime.parts.exits.onPtyExit('pty-claude', 0)
  }
}

const UNKNOWN_QUESTION = 'Select workspace profile:\r\n  1. Standard\r\n  2. Compact\r\n'

// Catches a lost launch prompt typed into an unrecognised startup question after 1.5 s of silence.
it('holds a fresh Claude launch prompt during an unknown quiet question until the box appears', async () => {
  vi.useFakeTimers()
  const pane = openFreshClaudeLaunch()
  try {
    const delivered = deliverTerminalAgentLaunchPrompt({
      runtime: pane.runtime,
      handle: pane.handle,
      agent: 'claude',
      freshLaunch: true,
      text: 'fix the bug'
    })
    pane.feed(`\x1b[?2004h${UNKNOWN_QUESTION}`)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(pane.writes).toEqual([])

    pane.feed('\x1b[?2031h❯\u00a0')
    expect(await settle(delivered)).toBe(true)
    expect(pane.writes.filter((chunk) => chunk.includes('fix the bug'))).toHaveLength(1)
  } finally {
    await pane.close()
  }
})

// Guards screen reader mode, where Claude sets its rest title without drawing an input box.
it('sends a fresh Claude launch prompt when Claude sets its rest title without an input box', async () => {
  vi.useFakeTimers()
  const pane = openFreshClaudeLaunch()
  try {
    const delivered = deliverTerminalAgentLaunchPrompt({
      runtime: pane.runtime,
      handle: pane.handle,
      agent: 'claude',
      freshLaunch: true,
      text: 'fix the bug'
    })
    pane.feed('\x1b[?2004h\x1b]0;✳ Claude Code\x07$ ')
    expect(await settle(delivered)).toBe(true)
    expect(pane.writes.filter((chunk) => chunk.includes('fix the bug'))).toHaveLength(1)
  } finally {
    await pane.close()
  }
})

// Catches a shell-written "claude" title without command marks settling a launch wait over a question.
it('keeps a Claude launch tui-idle wait pending on a name-only shell title without command marks', async () => {
  vi.useFakeTimers()
  const pane = openFreshClaudeLaunch()
  try {
    pane.feed(`\x1b]0;claude\x07${UNKNOWN_QUESTION}`)
    const outcome = pane.runtime.parts.input
      .waitForTerminal(pane.handle, {
        condition: 'tui-idle',
        launchReadiness: true,
        timeoutMs: 8_000
      })
      .then((result) => result.satisfied)
      .catch((error: Error) => error.message)
    expect(await settle(outcome)).toBe('timeout')
  } finally {
    await pane.close()
  }
})
