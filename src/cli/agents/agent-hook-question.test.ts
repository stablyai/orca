import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { AGENT_HOOK_QUESTION_CHOICES } from '../../shared/agent-hook-listener/configuration/agent-hook-question'
import {
  agentHookQuestionResult,
  formatAgentHookQuestionResult,
  hookQuestionHosts
} from './agent-hook-question'
import { RuntimeClient } from '../runtime/client'

it('names the exact answer command for every choice, since the commands are not listed in help', () => {
  const result = agentHookQuestionResult(
    {
      ask: true,
      agent: 'claude',
      title: 'Orca works best with hooks',
      body: 'body',
      configPath: '~/.claude/settings.json',
      choices: AGENT_HOOK_QUESTION_CHOICES
    },
    'claude'
  )
  const commands = [
    'orca agent hooks answer --agent claude --choice install',
    'orca agent hooks answer --agent claude --choice install-all',
    'orca agent hooks answer --agent claude --choice not-now',
    'orca agent hooks answer --agent claude --choice dont-ask-again'
  ]
  expect(result.ask && Object.values(result.answerCommands)).toEqual(commands)
  const text = formatAgentHookQuestionResult(result)
  for (const command of commands) {
    expect(text.split('\n')).toContain(`  ${command}`)
  }
})

it.each([false, true])('resolves hook consent commands with consent active=%s', async (active) => {
  const profile = mkdtempSync(join(tmpdir(), 'orca-hook-consent-cli-'))
  const priorExitCode = process.exitCode
  const output = vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.stubEnv('ORCA_USER_DATA_PATH', profile)
  vi.stubEnv('ORCA_SESSION_TOOL_TOKEN', undefined)
  vi.stubEnv('ORCA_TERMINAL_HANDLE', undefined)
  vi.resetModules()
  vi.doMock(
    '../../shared/agent-hook-listener/configuration/agent-hook-consent',
    async (importOriginal) => ({
      ...(await importOriginal<object>()),
      AGENT_HOOK_CONSENT_ACTIVE: active
    })
  )
  try {
    const { main } = await import('../index.js')
    const group = ['agent', 'hooks']
    await main([...group, '--help'])
    expect(output.mock.lastCall?.[0]).not.toMatch(/question|answer/)
    await main(['agent-context', '--json'])
    const context = JSON.parse(String(output.mock.lastCall?.[0]))
    const commands = context.commands.map(({ command }: { command: string }) => command)
    expect(commands).not.toContain('agent hooks question')
    expect(commands).not.toContain('agent hooks answer')

    for (const command of ['question', 'answer']) {
      process.exitCode = undefined
      await main([...group, command, '--help'])
      const help = output.mock.lastCall?.[0]
      if (active) {
        expect(process.exitCode).toBeUndefined()
        expect(help).toMatch(new RegExp(`Usage: .* agent hooks ${command} .*--agent <id>`))
      } else {
        expect(process.exitCode).toBe(1)
        expect(help).toContain(`Unknown command: agent hooks ${command}`)
      }
      const args = command === 'answer' ? ['--choice', 'not-now'] : []
      await main([...group, command, '--agent', 'claude', ...args, '--json'])
      const response = JSON.parse(String(output.mock.lastCall?.[0]))
      if (!active) {
        expect(response).toMatchObject({
          ok: false,
          error: { code: 'invalid_argument', message: `Unknown command: agent hooks ${command}` }
        })
      } else if (command === 'question') {
        expect(response).toMatchObject({ ok: true, result: { ask: false } })
      } else {
        expect(response).toMatchObject({
          ok: false,
          error: {
            code: 'runtime_error',
            message: 'Start Orca before answering its hook question.'
          }
        })
      }
    }
  } finally {
    vi.doUnmock('../../shared/agent-hook-listener/configuration/agent-hook-consent')
    vi.resetModules()
    vi.unstubAllEnvs()
    output.mockRestore()
    process.exitCode = priorExitCode
    rmSync(profile, { recursive: true, force: true })
  }
})

it('opens the named paired server itself, since hook commands are always given this computer', async () => {
  const local = new RuntimeClient(tmpdir(), 1000, null, null)
  const named = await hookQuestionHosts(local, new Map([['environment', 'Build box']]))
  expect(named.scope).toBe("--environment 'Build box'")
  expect(named.hosts.map((host) => host.name)).toEqual(['Build box'])
  expect(named.hosts[0].client).not.toBe(local)
  expect(named.hosts[0].sweep).toBeUndefined()

  const here = await hookQuestionHosts(local, new Map([['environment', 'local']]))
  expect(here).toMatchObject({ scope: '--environment local', hosts: [{ name: 'this computer' }] })
  expect(here.hosts[0].client).toBe(local)

  await expect(hookQuestionHosts(local, new Map([['pairing-code', 'x']]))).rejects.toThrow(
    'Save the server first'
  )
  await expect(
    hookQuestionHosts(
      local,
      new Map([
        ['environment', 'Build box'],
        ['hosts', 'all']
      ])
    )
  ).rejects.toThrow('Use either')
  // Naming this computer must not widen the command to every saved server.
  await expect(
    hookQuestionHosts(
      local,
      new Map([
        ['environment', 'local'],
        ['hosts', 'all']
      ])
    )
  ).rejects.toThrow('Use either')
})
