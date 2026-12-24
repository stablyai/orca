import { expect, it } from 'vitest'
import { resolveResumeLaunchRecipe } from './resume-launch-recipe'

const session = { key: 'session_id', id: 's1' } as const
const settings = {
  agentDefaultArgs: { goose: '--debug' },
  agentDefaultEnv: {
    goose: { HTTPS_PROXY: 'http://proxy', GOOSE_MODE: 'auto', goose_mode: 'auto' },
    claude: {
      HTTPS_PROXY: 'http://proxy',
      CLAUDE_CONFIG_DIR: '/home/u/.claude-orca',
      claude_config_dir: '/home/u/.claude-orca',
      HOME: '/home/other'
    }
  }
}

it("gives an unrecorded resume the user's variables but no Arguments or permission", () => {
  expect(resolveResumeLaunchRecipe(undefined, 'goose', session, settings)).toEqual({
    agentArgs: '',
    agentEnv: { HTTPS_PROXY: 'http://proxy' }
  })
})

it('leaves out variables that would look for the unrecorded session in another folder', () => {
  expect(resolveResumeLaunchRecipe(undefined, 'claude', session, settings)).toEqual({
    agentArgs: '',
    agentEnv: { HTTPS_PROXY: 'http://proxy' }
  })
})

it('replays a recorded launch exactly, whatever the settings say now', () => {
  const recorded = { agentArgs: '', agentEnv: {} }
  expect(resolveResumeLaunchRecipe(recorded, 'goose', session, settings)).toEqual(recorded)
})
