import { describe, expect, it } from 'vitest'
import type { AgentProviderSessionMetadata } from '../../agent-session/lifecycle/agent-session-resume'
import { resolveResumeLaunchRecipe } from './resume-launch-recipe'

describe('resume without a recorded launch config applies the current settings env (#74184)', () => {
  const session: AgentProviderSessionMetadata = {
    key: 'session_id',
    id: 'sess-1',
    permissionMode: 'bypassPermissions'
  }

  it('carries the configured agentDefaultEnv the way cold start does', () => {
    const settings = { agentDefaultEnv: { codex: { HTTP_PROXY: 'http://proxy.local:8080' } } }
    const recipe = resolveResumeLaunchRecipe(undefined, 'codex', null, settings)
    expect(recipe.agentEnv).toEqual({ HTTP_PROXY: 'http://proxy.local:8080' })
  })

  it('still applies built-in default env when settings carry none for the agent', () => {
    const recipe = resolveResumeLaunchRecipe(undefined, 'codex', null, {
      agentDefaultEnv: { claude: { CLAUDE_CODE_MAX_OUTPUT_TOKENS: '32000' } }
    })
    expect(recipe.agentEnv).toEqual({})
    expect(resolveResumeLaunchRecipe(undefined, 'goose', null, {}).agentEnv).toEqual({
      GOOSE_MODE: 'auto'
    })
  })

  it('a recorded config still replays verbatim, and Claude keeps only the reported bypass', () => {
    const recorded = {
      agentArgs: '--no-daemon',
      agentEnv: { HTTP_PROXY: 'http://recorded:1' }
    }
    expect(
      resolveResumeLaunchRecipe(recorded, 'codex', null, {
        agentDefaultEnv: { codex: { HTTP_PROXY: 'http://current:2' } }
      })
    ).toEqual({ agentArgs: '--no-daemon', agentEnv: { HTTP_PROXY: 'http://recorded:1' } })
    expect(resolveResumeLaunchRecipe(undefined, 'claude', session, {}).agentArgs).toBeTruthy()
    expect(resolveResumeLaunchRecipe(undefined, 'claude', session, {}).agentEnv).toEqual({})
  })
})
