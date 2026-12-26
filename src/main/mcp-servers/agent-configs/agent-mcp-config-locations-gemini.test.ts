import { join } from 'node:path'
import { expect, it } from 'vitest'
import { agentMcpConfigLocations } from './agent-mcp-config-locations'

it("reads a launch's Gemini settings in the launch's GEMINI_CLI_HOME", async () => {
  const context = {
    homeDir: '/remote-home',
    env: { GEMINI_CLI_HOME: '/accounts/gemini-1' },
    platform: 'darwin' as const
  }
  const [launch] = await agentMcpConfigLocations('gemini', { ...context, forLaunch: true })
  expect(launch?.path).toBe(join('/accounts/gemini-1', '.gemini', 'settings.json'))
  // Without a launch, the value in Orca's own environment is not a launch's folder.
  const [own] = await agentMcpConfigLocations('gemini', context)
  expect(own?.path).toBe(join('/remote-home', '.gemini', 'settings.json'))
})
