import { expect, it } from 'vitest'
import { PluginHookDeniedError } from '../../../../plugins/hooks/plugin-hook-dispatch'
import { assertAgentPromptPermissionSafe } from '../../../terminal/input/agent-prompt-permission-hold'
import { AgentPromptActivities } from '../../../terminal/input/agent-prompt-activities'
import { AgentPromptLifecycles } from '../../../terminal/input/agent-prompt-lifecycles'
import {
  deliverTerminalAgentLaunchPrompt,
  type TerminalPromptRuntime
} from './agent-launch-terminal-prompt'

function refusePermission(source: 'title' | 'hook' | 'screen' | 'cleared'): void {
  const lifecycles = new AgentPromptLifecycles({
    classifyTitle: () => null,
    getTitleDisplayClear: () => null
  })
  const oldDialog = Date.now() - 60_000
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
              updatedAt: Date.now(),
              stateStartedAt: Date.now(),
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
  const input: Pick<
    TerminalPromptRuntime['parts']['input'],
    'waitForTerminal' | 'sendTerminalAgentPrompt'
  > = {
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
  const holds: string[] = []
  const accepted = await deliverTerminalAgentLaunchPrompt({
    runtime: { parts: { input } } as TerminalPromptRuntime,
    handle: 'pane',
    agent: 'claude',
    freshLaunch: false,
    text: 'continue',
    onHold: (hold) => holds.push(hold)
  })
  expect(accepted).toBe(false)
  expect(holds).toEqual([reason])
}
