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
      hosted: { url: 'https://example.invalid/mcp', enabled: true },
      tokenAuth: { url: 'https://example.invalid/token', bearer_token_env_var: 'FIXTURE_TOKEN' },
      envAuth: {
        url: 'https://example.invalid/env',
        env_http_headers: { AUTHORIZATION: 'FIXTURE_HEADER' }
      },
      staticAuth: {
        url: 'https://example.invalid/static',
        http_headers: { Authorization: 'inert' }
      }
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
    const policy = codexWorkspaceMcpOverrides(effectiveConfig, ['alpha', 'disabled'])
    expect(policy.args).toEqual([
      '-c',
      'mcp_servers.beta.enabled=false',
      '-c',
      'mcp_servers.disabled.enabled=false'
    ])
    expect(policy.admitted).toEqual([
      { name: 'alpha', canSignIn: false },
      { name: 'envAuth', canSignIn: false },
      { name: 'hosted', canSignIn: true },
      { name: 'required', canSignIn: false },
      { name: 'staticAuth', canSignIn: false },
      { name: 'tokenAuth', canSignIn: false }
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
