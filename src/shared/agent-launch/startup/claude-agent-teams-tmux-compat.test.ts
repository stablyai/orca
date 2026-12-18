import { expect, it } from 'vitest'
import {
  addClaudeTeammateModeAuto,
  addClaudeTeammateModeInProcess,
  isDirectClaudeCommand,
  parseTmuxArgs,
  parseTmuxEnvOverrides,
  renderTmuxFormat,
  tmuxPaneCommand,
  tmuxSendKeysText
} from './claude-agent-teams-tmux-compat'

it('sends consecutive key arguments without inserting spaces', () => {
  expect(tmuxSendKeysText(['hello', ' world', 'Enter'], false)).toBe('hello world\r')
  expect(tmuxSendKeysText(['a', 'b', 'Enter'], true)).toBe('abEnter')
})

it('adds the teammate mode to claude after its own folder assignment', () => {
  const resume = `CLAUDE_CONFIG_DIR='/opt/a'"'"'s claude' claude '--resume' 's-1'`
  expect(isDirectClaudeCommand(resume)).toBe(true)
  expect(addClaudeTeammateModeAuto(resume)).toBe(
    `CLAUDE_CONFIG_DIR='/opt/a'"'"'s claude' claude --teammate-mode auto '--resume' 's-1'`
  )
  expect(addClaudeTeammateModeInProcess("ORCA_CLAUDE_PROFILE_POINTER=/dev/null claude '-c'")).toBe(
    "ORCA_CLAUDE_PROFILE_POINTER=/dev/null claude --teammate-mode in-process '-c'"
  )
  expect(isDirectClaudeCommand("CLAUDE_CONFIG_DIR='/a' claude; rm -rf x")).toBe(false)
  expect(isDirectClaudeCommand('CLAUDE_CONFIG_DIR=$(x) claude')).toBe(false)
})

it('handles quoted claude executable paths when adding teammate mode', () => {
  const singleQuoted = "'/Users/Jane Doe/Application Support/Orca/claude' '--resume' 's-1'"
  expect(isDirectClaudeCommand(singleQuoted)).toBe(true)
  expect(addClaudeTeammateModeAuto(singleQuoted)).toBe(
    "'/Users/Jane Doe/Application Support/Orca/claude' --teammate-mode auto '--resume' 's-1'"
  )

  const doubleQuoted = '"/Applications/Claude Code/claude" --model opus'
  expect(isDirectClaudeCommand(doubleQuoted)).toBe(true)
  expect(addClaudeTeammateModeInProcess(doubleQuoted)).toBe(
    '"/Applications/Claude Code/claude" --teammate-mode in-process --model opus'
  )

  const withFolder = `CLAUDE_CONFIG_DIR='/opt/a' '/Users/Jane Doe/bin/claude' '--resume' 's-1'`
  expect(isDirectClaudeCommand(withFolder)).toBe(true)
  expect(addClaudeTeammateModeAuto(withFolder)).toBe(
    `CLAUDE_CONFIG_DIR='/opt/a' '/Users/Jane Doe/bin/claude' --teammate-mode auto '--resume' 's-1'`
  )
})

it('respects quoted --teammate-mode flags and ignores mentions inside prompts or after --', () => {
  expect(addClaudeTeammateModeAuto("claude '--teammate-mode' 'in-process'")).toBe(
    "claude '--teammate-mode' 'in-process'"
  )
  expect(addClaudeTeammateModeAuto("claude '--teammate-mode=in-process'")).toBe(
    "claude '--teammate-mode=in-process'"
  )
  expect(addClaudeTeammateModeAuto("claude 'explain --teammate-mode behavior'")).toBe(
    "claude --teammate-mode auto 'explain --teammate-mode behavior'"
  )
  expect(addClaudeTeammateModeAuto("claude -- '--teammate-mode'")).toBe(
    "claude --teammate-mode auto -- '--teammate-mode'"
  )
})

it('keeps a command led by any other assignment indirect, as before', () => {
  expect(isDirectClaudeCommand('FOO=bar claude')).toBe(false)
  expect(isDirectClaudeCommand("CLAUDE_CONFIG_DIR='/a' FOO=bar claude")).toBe(false)
  expect(isDirectClaudeCommand('CLAUDE_CONFIG_DIR=~/.claude-work claude')).toBe(false)
})

it('quotes only the tmux pane arguments a login shell would not parse bare', () => {
  expect(tmuxPaneCommand(['echo one && echo two'], 'darwin')).toBe('echo one && echo two')
  const argv = ['/opt/node@20/bin/node', '--agent-id', 'researcher@team', './x/y:z', 'a b', '']
  expect(tmuxPaneCommand(argv, 'linux')).toBe(
    "/opt/node@20/bin/node --agent-id researcher@team ./x/y:z 'a b' ''"
  )
  expect(tmuxPaneCommand(['cmd', 'a b'], 'win32')).toBe('cmd a b')
})

it('stops tmux flag parsing at the first positional argument', () => {
  const respawn = parseTmuxArgs(
    ['-k', '-t', '%2', '/bin/sh', '-c', 'echo -t foo'],
    ['-c', '-e', '-t'],
    ['-k']
  )
  expect(respawn.values.get('-t')).toEqual(['%2'])
  expect(respawn.values.get('-c')).toBeUndefined()
  expect(respawn.positional).toEqual(['/bin/sh', '-c', 'echo -t foo'])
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

it('preserves tab-delimited columns in renderTmuxFormat while trimming non-tab formats', () => {
  expect(
    renderTmuxFormat('#{unknown}\t#{client_control_mode}', { client_control_mode: '0' }, '')
  ).toBe('\t0')
  expect(renderTmuxFormat('#{pane_id} #{unknown}', { pane_id: '%2' }, '')).toBe('%2')
})
