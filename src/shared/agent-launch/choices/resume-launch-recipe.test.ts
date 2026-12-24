import { expect, it } from 'vitest'
import { resolveResumeLaunchRecipe } from './resume-launch-recipe'

it('gives an unrecorded resume the configured connection variables but no permission', () => {
  const settings = {
    agentDefaultEnv: { copilot: { COPILOT_ALLOW_ALL: 'true', HTTPS_PROXY: 'http://proxy' } }
  }
  expect(
    resolveResumeLaunchRecipe(undefined, 'copilot', { key: 'session_id', id: 's1' }, settings)
  ).toEqual({ agentArgs: '', agentEnv: { HTTPS_PROXY: 'http://proxy' } })
})
