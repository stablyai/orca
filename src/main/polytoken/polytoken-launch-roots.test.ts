import { expect, it } from 'vitest'
import { resolvePolytokenHookDirectory } from '../agent-hooks/installation/agent-home-login-shell'
import { polytokenLaunchRoots } from './polytoken-launch-roots'

it('uses literal launch assignments, not prompt text or shell expansions, as hook destinations', () => {
  const directory = (command: string) =>
    resolvePolytokenHookDirectory(
      { POLYTOKEN_CONFIG_PATH: '/profile' },
      polytokenLaunchRoots({
        agentDefaultEnv: { polytoken: { POLYTOKEN_CONFIG_PATH: '/settings' } },
        agentCmdOverrides: { polytoken: command }
      }),
      '/home/dev'
    )
  expect(directory("OTHER=1 POLYTOKEN_CONFIG_PATH='/a b' polytoken --config-dir /isolated")).toBe(
    '/a b'
  )
  expect(directory("polytoken new --prompt 'POLYTOKEN_CONFIG_PATH=/other'")).toBe('/settings')
  expect(directory('POLYTOKEN_CONFIG_PATH="/tmp/$USER" polytoken')).toBeNull()
})
