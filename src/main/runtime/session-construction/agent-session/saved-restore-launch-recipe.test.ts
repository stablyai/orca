import { expect, it } from 'vitest'
import type { SleepingAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { resolveSavedRestoreLaunchRecipe } from './saved-restore-launch-recipe'

const providerSession = { key: 'session_id' as const, id: 'sess-1' }
const record = {
  agent: 'codex',
  providerSession,
  launchConfig: { agentArgs: '', agentEnv: { HTTPS_PROXY: 'old' } }
} as unknown as SleepingAgentSessionRecord

const settings = { agentDefaultEnv: { codex: { https_proxy: 'new' } } }

it('merges configured env by the execution platform passed in, not the server default', () => {
  const base = { agent: 'codex' as const, providerSession, record, liveRow: undefined, settings }
  expect(resolveSavedRestoreLaunchRecipe({ ...base, platform: 'linux' }).agentEnv).toEqual({
    HTTPS_PROXY: 'old',
    https_proxy: 'new'
  })
  expect(resolveSavedRestoreLaunchRecipe({ ...base, platform: 'win32' }).agentEnv).toEqual({
    HTTPS_PROXY: 'new'
  })
})
