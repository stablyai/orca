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
async function settle<T>(work: Promise<T>): Promise<T> {
  let done = false
  void work.finally(() => (done = true)).catch(() => {})
  while (!done) {
    await vi.advanceTimersByTimeAsync(50)
    await new Promise((r) => nextRealTick(r))
  }
  return work
}
afterEach(() => vi.useRealTimers())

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

function openFreshClaudeLaunch(isWsl = false) {
  const runtime = new OrcaRuntimeService()
  const writes: { data: string; at: number }[] = []
  const { records } = runtime.parts
  runtime.parts.ptyHost.setPtyController({
    write: (_ptyId: string, data: string) => (writes.push({ data, at: Date.now() }), true),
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
  runtime.parts.registry.registerPty('pty-claude', 'wt-claude', null, undefined, isWsl)
  const pty = records.ptysById.get('pty-claude')!
  pty.launchAgent = 'claude'
  records.terminalIdentity.setPtyIncarnationId(pty, 'inc-1')
  records.issuePtyHandle(pty)
  const [handle = ''] = records.handles.keys()
  const launch = () =>
    deliverTerminalAgentLaunchPrompt({
      runtime,
      handle,
      agent: 'claude',
      freshLaunch: true,
      text: 'fix the bug'
    })
  const feed = (chunk: string) => runtime.parts.ingestion.onPtyData('pty-claude', chunk, Date.now())
  const close = () => runtime.parts.exits.onPtyExit('pty-claude', 0)
  return { runtime, handle, writes, launch, feed, close }
}

const MCP_QUESTION =
  'New MCP server found in this project: demo\r\n  ❯ Continue without using this MCP server\r\n  enter to confirm · esc to reject\r\n'
const CLEAR_TO_COMPOSER = `\x1b[2J\x1b[H\x1b]0;✳ Claude Code\x07${'Claude Code\r\n'.repeat(12)}\x1b[?2031h❯\u00a0`

// Catches a launch prompt typed into a Claude 2.1.358 startup menu (`esc to reject`) before the user answers.
it('holds a fresh Claude launch prompt during a recognised startup question until answered', async () => {
  vi.useFakeTimers()
  const pane = openFreshClaudeLaunch()
  try {
    const delivered = pane.launch()
    pane.feed(`\x1b[?2004h${MCP_QUESTION}`)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(pane.writes).toEqual([])
    pane.feed(CLEAR_TO_COMPOSER)
    expect(await settle(delivered)).toBe(true)
    expect(pane.writes.filter((w) => w.data.includes('fix the bug'))).toHaveLength(1)
  } finally {
    await pane.close()
  }
})

// Catches a plain shell auto-title releasing a fresh Claude launch prompt during silent boot before the composer draws.
it('holds a fresh Claude launch prompt through silent boot under a plain claude title until the composer appears', async () => {
  vi.useFakeTimers()
  const pane = openFreshClaudeLaunch()
  try {
    pane.feed('$ claude\r\n\x1b]0;claude\x07')
    await vi.advanceTimersByTimeAsync(50)
    const delivered = pane.launch()
    await vi.advanceTimersByTimeAsync(7_500)
    expect(pane.writes).toEqual([])
    pane.feed(CLEAR_TO_COMPOSER)
    expect(await settle(delivered)).toBe(true)
    expect(pane.writes.filter((w) => w.data.includes('fix the bug'))).toHaveLength(1)
  } finally {
    await pane.close()
  }
})

// Guards main-equivalent delivery for a title-only Claude and fallback delivery when neither sign shows or on WSL.
it('delivers a title-only Claude after the quiet window, and via fallback when neither sign shows or on WSL', async () => {
  vi.useFakeTimers()
  for (const [isWsl, chunk, minMs, maxMs] of [
    [false, '\x1b[?2004h\x1b]0;✳ Claude Code\x07$ ', 1_500, 2_000],
    [false, '\x1b[?2004h$ ', 1_500, 2_000],
    [true, '$ ', 0, 1_000]
  ] as const) {
    const pane = openFreshClaudeLaunch(isWsl)
    const platformSpy = isWsl ? vi.spyOn(process, 'platform', 'get').mockReturnValue('win32') : null
    try {
      const startedAt = Date.now()
      const delivered = isWsl
        ? pane.runtime.parts.startupPrompts.deliverStartupFollowup(pane.handle, {
            agent: 'claude',
            prompt: 'fix the bug'
          })
        : pane.launch()
      pane.feed(chunk)
      expect(await settle(delivered)).toBe(true)
      const promptWrites = pane.writes.filter((w) => w.data.includes('fix the bug'))
      expect(promptWrites).toHaveLength(1)
      expect(promptWrites[0]!.at - startedAt).toBeGreaterThanOrEqual(minMs)
      expect(promptWrites[0]!.at - startedAt).toBeLessThan(maxMs)
    } finally {
      platformSpy?.mockRestore()
      await pane.close()
    }
  }
})
