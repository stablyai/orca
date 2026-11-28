import { describe, expect, it } from 'vitest'
import { parseOrcaYaml } from '../../../shared/workspace-setup/orca-yaml'
import { codexWorkspaceMcpOverrides } from './codex-workspace-mcp-policy'

const effectiveConfig = {
  config: {
    mcp_servers: {
      alpha: { command: 'fixture-alpha', enabled: true },
      beta: { command: 'fixture-beta', enabled: true },
      disabled: { command: 'fixture-disabled', enabled: true },
      required: { command: 'fixture-required', enabled: true, required: true },
      hosted: { url: 'https://example.invalid/mcp', enabled: true }
    }
  },
  layers: [{ config: { mcp_servers: { disabled: { enabled: false } } } }],
  origins: {}
}

describe('workspace Codex inherited stdio policy', () => {
  it('starts no optional stdio servers when the checkout opts in with an empty list', () => {
    const config = parseOrcaYaml('worktree:\n  codexMcpAllowlist: []')
    const allowlist = config?.worktree?.codexMcpAllowlist
    expect(allowlist).toEqual([])
    expect(codexWorkspaceMcpOverrides(effectiveConfig, allowlist!).args).toEqual([
      '-c',
      'mcp_servers.alpha.enabled=false',
      '-c',
      'mcp_servers.beta.enabled=false',
      '-c',
      'mcp_servers.disabled.enabled=false'
    ])
  })

  it('allows exactly the selected optional server without reviving a disabled configuration layer', () => {
    expect(codexWorkspaceMcpOverrides(effectiveConfig, ['alpha', 'disabled']).args).toEqual([
      '-c',
      'mcp_servers.beta.enabled=false',
      '-c',
      'mcp_servers.disabled.enabled=false'
    ])
  })

  it('refuses a managed stdio server that the workspace cannot turn off', () => {
    expect(() =>
      codexWorkspaceMcpOverrides(
        {
          ...effectiveConfig,
          origins: {
            'mcp_servers.alpha.command': { name: { type: 'legacyManagedConfigTomlFromMdm' } }
          }
        },
        []
      )
    ).toThrow('Managed Codex configuration keeps MCP server "alpha" enabled.')
  })

  it('leaves workspaces without a policy on their existing settings', () => {
    const config = parseOrcaYaml('worktree:\n  sharedDirectories: [node_modules]')
    expect(config?.worktree?.codexMcpAllowlist).toBeUndefined()
  })
})
