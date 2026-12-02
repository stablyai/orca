import { beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { resolveAgentAccountRestartResumeStartup } from './agent-account-restart-startup'

const PANE = { tabId: 'tab-1', leafId: '11111111-1111-4111-8111-111111111111', worktreeId: 'wt-1' }

function restartCommand(state: 'working' | 'done', continueBusySessions: boolean): string {
  const paneKey = makePaneKey(PANE.tabId, PANE.leafId)
  useAppStore.setState((s) => ({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the restart reads only these settings.
    settings: { claudeAccountSwitchContinueBusySessions: continueBusySessions } as GlobalSettings,
    agentStatusByPaneKey: s.agentStatusByPaneKey.replace([
      [
        paneKey,
        {
          paneKey,
          state,
          agentType: 'claude',
          providerSession: { key: 'session_id', id: 'session-1' },
          prompt: 'fix the build',
          terminalTitle: 'claude',
          updatedAt: 1_700_000_000_000,
          stateStartedAt: 1_700_000_000_000,
          stateHistory: []
        }
      ]
    ])
  }))
  return resolveAgentAccountRestartResumeStartup('claude', PANE)!.command
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('asks a Claude cut off mid-turn by an account switch to carry on, only when that is turned on', () => {
  expect(restartCommand('working', true)).toMatch(/session-1["']? .+Then carry on\.["']?$/)
  expect(restartCommand('done', true)).toMatch(/session-1["']?$/)
  expect(restartCommand('working', false)).toMatch(/session-1["']?$/)
})
