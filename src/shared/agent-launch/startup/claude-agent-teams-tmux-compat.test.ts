import { expect, it } from 'vitest'
import {
  addClaudeTeammateModeAuto,
  addClaudeTeammateModeInProcess,
  isDirectClaudeCommand,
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

it('keeps a command led by any other assignment indirect, as before', () => {
  expect(isDirectClaudeCommand('FOO=bar claude')).toBe(false)
  expect(isDirectClaudeCommand("CLAUDE_CONFIG_DIR='/a' FOO=bar claude")).toBe(false)
  expect(isDirectClaudeCommand('CLAUDE_CONFIG_DIR=~/.claude-work claude')).toBe(false)
})
