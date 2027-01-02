import { describe, expect, it } from 'vitest'
import { agentMcpConfigLocations } from './agent-mcp-config-locations'

describe('agentMcpConfigLocations for GJC', () => {
  it('reads a renamed GJC configuration root on Windows', async () => {
    await expect(
      agentMcpConfigLocations('gajae-code', {
        homeDir: 'C:\\Users\\example',
        env: { GJC_CONFIG_DIR: '.gjc-nightly' },
        platform: 'win32'
      })
    ).resolves.toEqual([
      {
        agent: 'gajae-code',
        path: 'C:\\Users\\example\\.gjc-nightly\\agent\\mcp.json',
        format: 'json',
        scope: 'user'
      }
    ])
  })

  it('finds a differently spelled GJC override in a Windows launch environment', async () => {
    await expect(
      agentMcpConfigLocations('gajae-code', {
        homeDir: 'C:\\Users\\example',
        env: { gjc_config_dir: '.gjc-nightly' },
        platform: 'win32'
      })
    ).resolves.toEqual([
      {
        agent: 'gajae-code',
        path: 'C:\\Users\\example\\.gjc-nightly\\agent\\mcp.json',
        format: 'json',
        scope: 'user'
      }
    ])
  })
})
