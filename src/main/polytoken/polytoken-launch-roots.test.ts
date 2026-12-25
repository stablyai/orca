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
  expect(directory("cd '/tmp/a b' && POLYTOKEN_CONFIG_PATH=/custom /opt/polytoken-dev")).toBe(
    '/custom'
  )
  expect(directory('cd /tmp && POLYTOKEN_CONFIG_PATH=/custom cd / && polytoken')).toBe('/settings')
  expect(directory('POLYTOKEN_CONFIG_PATH=$HOME cd / && XDG_CONFIG_HOME=/tmp polytoken')).toBe(
    '/settings'
  )
  expect(directory('cd /tmp && env -u POLYTOKEN_CONFIG_PATH XDG_CONFIG_HOME=/xdg polytoken')).toBe(
    '/xdg/polytoken'
  )
  expect(directory('cd /tmp && POLYTOKEN_CONFIG_PATH="$(pwd)" polytoken')).toBeNull()
  expect(directory('POLYTOKEN_CONFIG_PATH="/tmp/$USER" polytoken')).toBeNull()
})
