import { expect, it } from 'vitest'
import { planHermesStartupQuery } from '#shared/agent-launch/startup/hermes-startup-query'
import { createSequencedSetupAgentCommands } from '#shared/agent-launch/startup/setup-agent-sequencing'
import { terminalHookLaunch } from './managed-agent-hook-launch-reconcile'

it('identifies interactive split commands without a launch plan and preserves a fork pin', () => {
  const parse = (command: string) => terminalHookLaunch(undefined, command, {}, 'wsl.exe')
  expect(parse('codex')?.agent).toBe('codex')
  expect(parse('omp --model demo')?.agent).toBe('omp')
  expect(parse("CODEX_HOME='/home/Work' codex fork session")).toEqual({
    agent: 'codex',
    codexHome: '/home/Work'
  })
  for (const command of [
    'echo codex',
    'codex -v',
    'codex --version',
    'codex exec task',
    'mimo run task'
  ]) {
    expect(parse(command)).toBeUndefined()
  }
})

it('distinguishes a Codex wrapper separator from a prompt or an unrelated command', () => {
  const settings = () => ({ agentCmdOverrides: { codex: 'runner -- codex' } })
  const parse = (command: string) =>
    terminalHookLaunch('codex', command, {}, undefined, settings)?.agent
  expect(parse('')).toBeUndefined()
  expect(parse('echo -- codex')).toBeUndefined()
  expect(parse('codex --version; echo ready')).toBeUndefined()
  expect(parse('codex --version|cat')).toBeUndefined()
  expect(parse('codex git-credential')).toBeUndefined()
  expect(parse('codex -- git-credential')).toBe('codex')
  expect(parse('codex 3>"agent log" 2>&1')).toBe('codex')
  expect(parse('codex 3>>log exec task')).toBeUndefined()
  expect(parse('codex 3>$(printf log) exec task')).toBeUndefined()
  expect(parse('codex 3>"$(printf log)"')).toBeUndefined()
  expect(parse('codex 2>log --version')).toBeUndefined()
  expect(parse('codex 3>log|cat')).toBeUndefined()
  expect(parse('codex >log')).toBeUndefined()
  expect(parse('codex -- "a; b | c"')).toBe('codex')
  expect(parse('runner -- codex --profile work exec task')).toBeUndefined()
  expect(parse('runner -- codex --profile work -- exec')).toBe('codex')
})

it('recognizes a wrapped Hermes TUI without taking an unrelated shell for one', () => {
  const launch = (command: string) => terminalHookLaunch('hermes', command, {})
  expect(launch('hermes --model chat sessions list')).toBeUndefined()
  expect(launch('hermes chat --query "summarize this"')).toBeUndefined()
  expect(launch('hermes -p dev chat --query-file prompt.txt')).toBeUndefined()
  expect(launch('hermes chat -q ask --format=stream-json --tui')).toBeUndefined()
  expect(launch('hermes -p dev chat --oneshot -q test')).toBeUndefined()
  expect(launch('hermes -z test')).toBeUndefined()
  expect(launch('hermes chat --query "--profile=work" -p dev --tui')?.hermesProfile).toBe('dev')
  expect(launch('hermes --resume sessions --tui')?.agent).toBe('hermes')
  for (const shell of ['posix', 'powershell'] as const) {
    const query = planHermesStartupQuery({
      baseCommand: 'hermes --tui',
      prompt: 'hello',
      shell,
      platform: shell === 'posix' ? 'linux' : 'win32'
    })!
    expect(terminalHookLaunch('hermes', query.command, query.env)?.agent).toBe('hermes')
    expect(terminalHookLaunch('hermes', 'sh -c "echo hi"', query.env)?.agent).toBeUndefined()
  }
})

it('skips background commands without mistaking a prompt or option value for one', () => {
  expect(terminalHookLaunch('claude', 'claude --model sonnet stop job', {})?.agent).toBeUndefined()
  expect(terminalHookLaunch('claude', 'claude --model stop --bg task', {})?.agent).toBeUndefined()
  expect(terminalHookLaunch('claude', 'claude --model stop', {})?.agent).toBe('claude')
  expect(terminalHookLaunch('opencode', 'opencode -p run', {})?.agent).toBe('opencode')
})

it('reads a queued Codex command only in the setup runner that will execute it', () => {
  const { startupCommand, startupEnv } = createSequencedSetupAgentCommands({
    runnerScriptPath: '/work/setup.sh',
    platform: 'posix',
    startupCommand: 'codex',
    launchAgent: 'codex'
  })
  expect(terminalHookLaunch('codex', startupCommand, startupEnv)?.agent).toBe('codex')
  expect(terminalHookLaunch('codex', undefined, startupEnv)?.agent).toBeUndefined()
  expect(terminalHookLaunch('codex', 'codex --version', startupEnv)?.agent).toBeUndefined()
})

it('keeps the agent separator after npm has consumed its own', () => {
  const prefix = 'npm --prefix "work tree" exec'
  const parse = (command: string) => terminalHookLaunch('codex', `${prefix} ${command}`, {})?.agent
  expect(parse('codex')).toBe('codex')
  expect(parse('codex -- exec task')).toBeUndefined()
  expect(parse('-- codex -- exec')).toBe('codex')
  expect(parse('echo -- codex')).toBeUndefined()
})
