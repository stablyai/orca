import { expect, it } from 'vitest'
import { resolveAgentTerminalCommand } from './agent-terminal-command-resolution'

it('substitutes only the Aijentra executable, not a folder, argument or explicit path', async () => {
  const host = { shell: 'posix' } as const
  const aliasOnly = async () => new Set(['aijentrawork'])
  const launch = {
    launchAgent: 'openworkbuddy',
    command: "cd '/work/openworkbuddy' && openworkbuddy --model openworkbuddy",
    launchConfig: {
      agentArgs: '',
      agentEnv: {},
      agentCommand: 'openworkbuddy --model openworkbuddy'
    }
  } as const
  const resolved = await resolveAgentTerminalCommand(launch, host, aliasOnly)
  expect(resolved.command).toBe("cd '/work/openworkbuddy' && aijentrawork --model openworkbuddy")
  expect(resolved.launchConfig.agentCommand).toBe('aijentrawork --model openworkbuddy')
  const custom = { ...launch, command: "'/my tools/openworkbuddy'" }
  expect((await resolveAgentTerminalCommand(custom, host, aliasOnly)).command).toBe(custom.command)
})
