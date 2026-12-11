import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { resolveAgentAccountRestartResumeStartup } from './agent-account-restart-startup'

const PANE = { tabId: 'tab-1', leafId: '11111111-1111-4111-8111-111111111111', worktreeId: 'wt-1' }
const SWITCH_MESSAGE = 'Orca restarted this terminal to switch accounts'
const NOW = 1_700_000_000_000

function workingPaneRestartCommand(
  agent: 'claude' | 'codex' | 'antigravity',
  continueBusySessions: boolean
): string {
  const paneKey = makePaneKey(PANE.tabId, PANE.leafId)
  useAppStore.setState((s) => ({
    settings: {
      ...getDefaultSettings('/fixture-home'),
      ...(continueBusySessions ? { claudeAccountSwitchContinueBusySessions: true } : {})
    },
    agentStatusByPaneKey: s.agentStatusByPaneKey.replace([
      [
        paneKey,
        {
          paneKey,
          agentType: agent,
          state: 'working',
          providerSession: {
            key: agent === 'antigravity' ? 'conversation_id' : 'session_id',
            id: 'session-1'
          },
          prompt: 'fix the build',
          terminalTitle: agent,
          updatedAt: NOW,
          stateStartedAt: 1,
          stateHistory: []
        }
      ]
    ])
  }))
  return resolveAgentAccountRestartResumeStartup(agent, PANE)!.command
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})

afterEach(() => {
  vi.useRealTimers()
})

it('asks a working lead cut off by an account switch to carry on', () => {
  expect(workingPaneRestartCommand('claude', true)).toContain(SWITCH_MESSAGE)
})

it('resumes a working lead with nothing after the session when the setting is off', () => {
  expect(workingPaneRestartCommand('claude', false)).toMatch(/session-1["']?$/)
})

it.each(['codex', 'antigravity'] as const)(
  'never sends the message to a working %s pane',
  (agent) => {
    expect(workingPaneRestartCommand(agent, true)).not.toContain(SWITCH_MESSAGE)
  }
)
