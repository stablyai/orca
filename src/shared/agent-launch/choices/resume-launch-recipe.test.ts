import { describe, expect, it } from 'vitest'
import { hasRecordedResumeLaunchRecipe, resolveResumeLaunchRecipe } from './resume-launch-recipe'

describe('hasRecordedResumeLaunchRecipe', () => {
  it('returns false for the unrecorded non-Claude bare fallback', () => {
    const recipe = resolveResumeLaunchRecipe(undefined, 'antigravity', {
      key: 'conversation_id',
      id: 'conv-1'
    })
    expect(recipe).toEqual({ agentArgs: '', agentEnv: {} })
    expect(hasRecordedResumeLaunchRecipe(undefined, recipe)).toBe(false)
  })

  it('returns true for unrecorded Claude bypassPermissions reported by hooks', () => {
    const recipe = resolveResumeLaunchRecipe(undefined, 'claude', {
      key: 'session_id',
      id: 'sess-1',
      permissionMode: 'bypassPermissions'
    })
    expect(recipe.agentArgs).toBe('--dangerously-skip-permissions')
    expect(hasRecordedResumeLaunchRecipe(undefined, recipe)).toBe(true)
  })

  it('returns true when a launch config was genuinely recorded even with empty args', () => {
    const recorded = { agentCommand: 'agy', agentArgs: '', agentEnv: {} }
    const recipe = resolveResumeLaunchRecipe(recorded, 'antigravity', {
      key: 'conversation_id',
      id: 'conv-1'
    })
    expect(hasRecordedResumeLaunchRecipe(recorded, recipe)).toBe(true)
  })

  it('returns true when explicit option overrides were applied to an unrecorded resume', () => {
    const recipe = resolveResumeLaunchRecipe(undefined, 'antigravity', {
      key: 'conversation_id',
      id: 'conv-1'
    })
    expect(hasRecordedResumeLaunchRecipe(undefined, recipe, true)).toBe(true)
  })
})
