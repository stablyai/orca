import { describe, expect, it } from 'vitest'
import { resolveResumeLaunchRecipe } from './resume-launch-recipe'

describe('resolveResumeLaunchRecipe', () => {
  it('keeps the recorded Claude account, including the active-this-time choice', () => {
    for (const claudeAccountId of ['acct-1', '__active__']) {
      const recipe = resolveResumeLaunchRecipe(
        { agentArgs: '', agentEnv: {}, claudeAccountId },
        'claude',
        null,
        null
      )
      expect(recipe.claudeAccountId).toBe(claudeAccountId)
    }
  })

  it('records no account when the launch had none', () => {
    expect(
      resolveResumeLaunchRecipe({ agentArgs: '', agentEnv: {} }, 'claude', null, null)
    ).not.toHaveProperty('claudeAccountId')
  })
})
