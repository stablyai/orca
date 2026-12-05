import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { AGENT_SESSION_ACCOUNT_SWITCH_CONTINUATION_MESSAGE } from '../../../../../shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { resolveAgentAccountRestartResumeStartup } from './agent-account-restart-startup'

const PANE = { tabId: 'tab-1', leafId: '11111111-1111-4111-8111-111111111111', worktreeId: 'wt-1' }
const NOTHING_AFTER_SESSION = /session-1["']?$/
const LEAD_DONE = { state: 'done', stateStartedAt: 1 } as const
const NOW = 1_700_000_000_000

function restartCommand(
  row: Pick<AgentStatusEntry, 'state'> & Partial<AgentStatusEntry>,
  continueBusySessions = true
): string {
  const paneKey = makePaneKey(PANE.tabId, PANE.leafId)
  useAppStore.setState((s) => ({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the restart reads only these settings.
    settings: { claudeAccountSwitchContinueBusySessions: continueBusySessions } as GlobalSettings,
    agentStatusByPaneKey: s.agentStatusByPaneKey.replace([
      [
        paneKey,
        {
          paneKey,
          agentType: 'claude',
          providerSession: { key: 'session_id', id: 'session-1' },
          prompt: 'fix the build',
          terminalTitle: 'claude',
          updatedAt: NOW,
          stateStartedAt: 1,
          stateHistory: [],
          ...row
        }
      ]
    ])
  }))
  return resolveAgentAccountRestartResumeStartup('claude', PANE)!.command
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  useAppStore.setState(useAppStore.getInitialState(), true)
})

afterEach(() => {
  vi.useRealTimers()
})

it('asks a lead cut off mid-turn by an account switch to carry on, naming the switch', () => {
  expect(restartCommand({ state: 'working' })).toContain(
    AGENT_SESSION_ACCOUNT_SWITCH_CONTINUATION_MESSAGE
  )
})

it.each([
  ['an idle pane', { state: 'done' }, true],
  [
    'a lead whose own turn ended while its child work runs',
    { state: 'working', mainAgent: LEAD_DONE },
    true
  ],
  ['a row only background shells hold open', { state: 'working', workingMode: 'monitoring' }, true],
  ['a stale row', { state: 'working', updatedAt: NOW - 2 * 60 * 60 * 1000 }, true],
  ['a restored row no live event confirmed', { state: 'working', restoredUnconfirmed: true }, true],
  ['a working pane with the setting off', { state: 'working' }, false]
] as const)('resumes %s with nothing after the session', (_, row, continueBusySessions) => {
  expect(restartCommand(row, continueBusySessions)).toMatch(NOTHING_AFTER_SESSION)
})
