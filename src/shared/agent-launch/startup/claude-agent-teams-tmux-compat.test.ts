import { expect, it } from 'vitest'
import {
  addClaudeTeammateModeAuto,
  addClaudeTeammateModeInProcess,
  isDirectClaudeCommand,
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
