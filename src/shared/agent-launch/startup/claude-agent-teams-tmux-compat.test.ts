import { expect, it } from 'vitest'
import { parseTmuxEnvOverrides, tmuxPaneCommand } from './claude-agent-teams-tmux-compat'

it('quotes only the tmux pane arguments a login shell would not parse bare', () => {
  expect(tmuxPaneCommand(['echo one && echo two'], 'darwin')).toBe('echo one && echo two')
  const argv = ['/opt/node@20/bin/node', '--agent-id', 'researcher@team', './x/y:z', 'a b', '']
  expect(tmuxPaneCommand(argv, 'linux')).toBe(
    "/opt/node@20/bin/node --agent-id researcher@team ./x/y:z 'a b' ''"
  )
  expect(tmuxPaneCommand(['cmd', 'a b'], 'win32')).toBe('cmd a b')
})

it('filters invalid and reserved tmux -e env overrides case-insensitively', () => {
  expect(
    parseTmuxEnvOverrides([
      'FOO=a=b',
      'TMUX=/evil',
      'tmux_pane=%9',
      'Path=/tmp',
      'ORCA_AGENT_TEAMS_TOKEN=x',
      'BAD-KEY=1',
      'NO_EQ'
    ])
  ).toEqual({ FOO: 'a=b' })
})
