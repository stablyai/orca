import { expect, it } from 'vitest'
import { resolveAgentTerminalCreateOptions } from './runtime-agent-terminal-startup'
import { tokenizeStartupCommand } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'

const workspace = {
  id: 'folder:example-bot',
  path: '/workspace',
  connectionId: null,
  repo: null,
  folderWorkspace: null
}

async function compileCodex(sessionOptions: Record<string, string> | undefined, agentArgs: string) {
  const result = await resolveAgentTerminalCreateOptions(
    workspace,
    {
      startupAgent: 'codex',
      agentArgs,
      launchRuntime: {
        platform: 'linux',
        pty: { shellOverride: undefined, terminalWindowsWslDistro: null }
      }
    },
    {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the planner reads only these settings and Bot records.
      store: {
        getSettings: () => ({}),
        getBots: () => [
          {
            id: 'example',
            folderWorkspaceId: 'example-bot',
            agent: 'codex',
            launch: { model: 'gpt-6.2-astra', options: { effort: 'high', serviceTier: 'priority' } }
          }
        ]
      } as never,
      hostIdentity: 'local',
      toSessionOptions: () => undefined
    },
    sessionOptions
  )
  const parsed = tokenizeStartupCommand(result.command ?? '', 'posix')
  expect(parsed.ok).toBe(true)
  return parsed.ok ? parsed.tokens : []
}

it('keeps the explicit model while raw arguments override only inherited fields', async () => {
  const tokens = await compileCodex(
    { model: 'gpt-6.2-sol' },
    '--model gpt-6.2-terra -c model_reasoning_effort=medium'
  )
  expect(tokens).toContain('gpt-6.2-sol')
  expect(tokens).not.toContain('gpt-6.2-terra')
  expect(tokens).toContain('model_reasoning_effort=medium')
  expect(tokens.join(' ')).toMatch(/service_tier=.*priority/)
})

it('lets a raw model override an inherited model while keeping the other Bot choices', async () => {
  const tokens = await compileCodex(undefined, '--model gpt-6.2-terra')
  expect(tokens).toContain('gpt-6.2-terra')
  expect(tokens).not.toContain('gpt-6.2-astra')
  expect(tokens.join(' ')).toMatch(/model_reasoning_effort=.*high/)
  expect(tokens.join(' ')).toMatch(/service_tier=.*priority/)
})
