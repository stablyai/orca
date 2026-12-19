import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { ClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-router'
import { installClaudeProfileRouter } from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { StructuredAgentLaunchSources } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import { claudeNamingInvocation } from './claude-naming-invocation'

const CWD = '/tmp/workspace'
const SYSTEM_HOME = '/tmp/system-claude'
const POLICY_HOME = '/tmp/policy-claude'
const SAVED_HOME = '/tmp/saved-claude'

function createRecord(): AgentSessionRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: claudeNamingInvocation reads only accountHome and location.
  return {
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: SAVED_HOME },
    location: { workspaceId: 'ws-1', wslDistro: null }
  } as unknown as AgentSessionRecord
}

function createSources(overlay: Record<string, string>): StructuredAgentLaunchSources {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: claudeNamingInvocation reads only these source resolvers.
  return {
    resolveWorkspacePath: async () => CWD,
    resolveBaseEnvironment: async () => ({ PATH: '/usr/bin' }),
    resolveAgentLaunchEnv: () => overlay
  } as unknown as StructuredAgentLaunchSources
}

function installSystemRouter(): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: claudeNamingInvocation reads only preparation and systemDefaultHome.
  installClaudeProfileRouter({
    preparation: () => ({
      configDir: POLICY_HOME,
      envPatch: {},
      provenance: 'system'
    }),
    systemDefaultHome: () => SYSTEM_HOME
  } as unknown as ClaudeProfileRouter)
}

describe('claudeNamingInvocation', () => {
  afterEach(() => {
    installClaudeProfileRouter(undefined)
    vi.restoreAllMocks()
  })

  it('reads case-varied CLAUDE_CONFIG_DIR from the launch overlay on Windows', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    installSystemRouter()

    const customHome = '/tmp/custom-claude'
    const build = claudeNamingInvocation(
      createSources({ claude_config_dir: customHome }),
      () => [],
      () => ({ command: '/usr/bin/claude', prefixArgs: [] })
    )

    const inputs = await build(createRecord())
    expect(inputs.home).toBe(resolve(CWD, customHome))
  })

  it('falls back to systemHome when case-varied CLAUDE_CONFIG_DIR is blank', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    installSystemRouter()

    const build = claudeNamingInvocation(
      createSources({ Claude_Config_Dir: '   ' }),
      () => [],
      () => ({ command: '/usr/bin/claude', prefixArgs: [] })
    )

    const inputs = await build(createRecord())
    expect(inputs.home).toBe(resolve(CWD, SYSTEM_HOME))
  })

  it('keeps CLAUDE_CONFIG_DIR lookup case-sensitive on POSIX', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    installSystemRouter()

    const build = claudeNamingInvocation(
      createSources({ claude_config_dir: '/tmp/custom-claude' }),
      () => [],
      () => ({ command: '/usr/bin/claude', prefixArgs: [] })
    )

    const inputs = await build(createRecord())
    expect(inputs.home).toBe(resolve(CWD, SYSTEM_HOME))
  })
})
