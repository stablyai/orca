import { expect, it } from 'vitest'
import { PluginHookDeniedError } from '../../../../plugins/hooks/plugin-hook-dispatch'
import { assertAgentPromptPermissionSafe } from '../../../terminal/input/agent-prompt-permission-hold'
import type { AgentPromptActivity } from '../../../terminal/input/agent-prompt-submission-verification'
import { AgentPromptWritability } from '../../../terminal/input/agent-prompt-writability'
import { resolveTerminalSendTarget } from '../../../terminal/input/terminal-send-target'
import type { TerminalRecords } from '../../../terminal/records/terminal-records-contract'
import {
  deliverTerminalAgentLaunchPrompt,
  type TerminalPromptRuntime
} from './agent-launch-terminal-prompt'

const blocked = { status: 'permission', permissionSource: 'hook' } as AgentPromptActivity
const disconnected = () =>
  resolveTerminalSendTarget(
    {
      getLivePtyForHandle: () => ({ pty: { connected: false } })
    } as unknown as TerminalRecords,
    'pane'
  )

// Losing the terminal after Enter must remain unconfirmed without inviting a duplicate submission.
it.each([
  ['send_permission', () => assertAgentPromptPermissionSafe(blocked, blocked), false],
  [
    'send_plugin_denied',
    () => {
      throw new PluginHookDeniedError('agent.prompt.before', 'private', 'private')
    },
    false
  ],
  ['send_not_writable', disconnected, false],
  [
    'launch_binding',
    () =>
      new AgentPromptWritability({
        getLifecycleGeneration: () => 2,
        assertHandleTargetsPty: () => {},
        getPty: () => undefined,
        isStopRequested: () => false,
        getBinding: () => ({ ptyId: 'pty', processIncarnation: 'next', generation: 2 })
      }).assertGeneration('pty', 1),
    false
  ],
  ['send_after_enter', disconnected, true],
  [
    'send_failed',
    () => {
      throw new Error('agent_prompt_blocked')
    },
    false
  ]
] as const)('reports %s without changing launch acceptance', async (reason, fail, entered) => {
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
  const holds: unknown[] = []
  const accepted = await deliverTerminalAgentLaunchPrompt({
    runtime: { parts: { input } } as TerminalPromptRuntime,
    handle: 'pane',
    agent: 'claude',
    freshLaunch: false,
    text: 'continue',
    onHold: (...args) => holds.push(args)
  })
  expect(accepted).toBe(false)
  expect(holds).toEqual([reason === 'send_permission' ? [reason, 'hook'] : [reason]])
})
