import { expect, it } from 'vitest'
import { resolveResumeLaunchRecipe } from './resume-launch-recipe'

it('replays a recorded launch, and adds env configured since', () => {
  const recipe = resolveResumeLaunchRecipe(
    { agentArgs: '--model opus', agentEnv: { KEPT: 'recorded', UPDATED: 'old' } },
    'codex',
    null,
    { agentDefaultEnv: { codex: { UPDATED: 'new', HTTP_PROXY: 'http://proxy' } } }
  )
  expect(recipe.agentArgs).toBe('--model opus')
  expect(recipe.agentEnv).toEqual({
    KEPT: 'recorded',
    UPDATED: 'new',
    HTTP_PROXY: 'http://proxy'
  })
})

it('applies configured env to a launch with no note', () => {
  const recipe = resolveResumeLaunchRecipe(undefined, 'codex', null, {
    agentDefaultEnv: { codex: { HTTPS_PROXY: 'http://proxy' } }
  })
  expect(recipe).toEqual({ agentArgs: '', agentEnv: { HTTPS_PROXY: 'http://proxy' } })
})

it('keeps a permission-bearing env from current settings out of a restore', () => {
  const recipe = resolveResumeLaunchRecipe(undefined, 'dsh', null, {
    agentDefaultEnv: { dsh: { DSH_PERMISSION_MODE: 'danger-full-access', HTTP_PROXY: 'p' } }
  })
  expect(recipe.agentEnv).toEqual({ HTTP_PROXY: 'p' })
})
