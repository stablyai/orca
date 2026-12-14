import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CLAUDE_HOOK_PLUGIN_DIR_ENV } from '../../../../shared/agent-hook-listener/providers/claude/claude-hook-plugin'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import { claudeRefusesMcpConfig } from '../../../mcp-servers/terminal/terminal-mcp-delivery'
import { createInstallPluginsHandler } from '../../../../wsl-guest/plugins/installation/wsl-install-plugins-handler'
import type { PluginOverlayManager } from '../../../../wsl-guest/plugins/overlays/plugin-overlay'
import { applyClaudeAgentViewEnv } from './claude-agent-view'
import { buildPtyHostEnv } from './assembly'
import type { BuildPtyHostEnvOptions } from './types'

describe('claude terminal sideload gates', () => {
  const temps: string[] = []

  async function makeTempDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'orca-sideload-gate-'))
    temps.push(dir)
    return dir
  }

  afterEach(async () => {
    vi.restoreAllMocks()
    await Promise.all(temps.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
  })

  it('skips P1/P2 plugin injection when claudeSideloadRefused is true while preserving user plugin dirs', () => {
    const userDataPath = '/tmp/orca-test-userdata'
    const fakeService = getClaudeAgentViewService(userDataPath)
    vi.spyOn(fakeService, 'read').mockReturnValue({
      pluginDir: '/orca/agent-view-plugin',
      configDir: '/users/dev/.claude'
    })

    const baseOpts: BuildPtyHostEnvOptions = {
      isPackaged: false,
      userDataPath,
      selectedCodexHomePath: null,
      agentStatusHooksEnabled: true,
      claudeSubagentNavigationEnabled: true,
      claudeSideloadRefused: true
    }

    const env: Record<string, string> = {
      CLAUDE_CODE_PLUGIN_DIRS: `/user/custom-plugin${delimiter}/old/orca-plugin`,
      ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: '/old/orca-plugin'
    }
    applyClaudeAgentViewEnv(env, baseOpts)

    expect(env.CLAUDE_CODE_PLUGIN_DIRS).toBe('/user/custom-plugin')
    expect(env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBeUndefined()
    expect(env.ORCA_CLAUDE_CONFIG_DIR).toBeUndefined()
  })

  it('omits P3 ORCA_CLAUDE_HOOK_PLUGIN_DIR and WSL agent-view env when claudeSideloadRefused is true', async () => {
    const root = await makeTempDir()
    const envBlocked: Record<string, string> = {}
    await buildPtyHostEnv('pty-blocked', envBlocked, {
      isPackaged: false,
      userDataPath: root,
      selectedCodexHomePath: null,
      agentStatusHooksEnabled: true,
      claudeSubagentNavigationEnabled: true,
      claudeSideloadRefused: true
    })
    expect(envBlocked[CLAUDE_HOOK_PLUGIN_DIR_ENV]).toBeUndefined()

    const envAllowed: Record<string, string> = {}
    await buildPtyHostEnv('pty-allowed', envAllowed, {
      isPackaged: false,
      userDataPath: root,
      selectedCodexHomePath: null,
      agentStatusHooksEnabled: true,
      claudeSubagentNavigationEnabled: true,
      claudeSideloadRefused: false
    })
    expect(envAllowed[CLAUDE_HOOK_PLUGIN_DIR_ENV]).toBeTruthy()
  })

  it('skips WSL guest claudeAgentView materialization when guest managed settings refuse sideloading', async () => {
    const root = await makeTempDir()
    const managedDir = join(root, 'managed')
    await mkdir(managedDir, { recursive: true })
    await writeFile(join(managedDir, 'managed-settings.json'), '{"disableSideloadFlags":true}')

    const materialize = vi.fn(() => ({
      pluginDir: '/guest/orca-agent-view',
      configDir: '/home/dev/.claude'
    }))
    const overlay: Pick<
      PluginOverlayManager,
      | 'setSources'
      | 'hasOpenCodeSource'
      | 'hasOpenCode2Source'
      | 'hasPiSource'
      | 'installOpenCodeStartupPromptPlugin'
    > & { claudeAgentView: { materialize: typeof materialize } } = {
      setSources: vi.fn(),
      hasOpenCodeSource: () => false,
      hasOpenCode2Source: () => false,
      hasPiSource: () => false,
      installOpenCodeStartupPromptPlugin: () => true,
      claudeAgentView: { materialize }
    }

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implements every PluginOverlayManager member invoked by createInstallPluginsHandler.
    const handler = createInstallPluginsHandler(overlay as unknown as PluginOverlayManager, {
      HOME: root,
      CLAUDE_CODE_MANAGED_SETTINGS_PATH: managedDir
    })
    const result = handler({ claudeAgentViewSource: 'export {}' })
    expect(materialize).not.toHaveBeenCalled()
    expect(result.overlayDirs.claudeAgentView).toBeUndefined()
  })

  it('refuses terminal MCP --mcp-config when managed settings set disableSideloadFlags: true', async () => {
    const root = await makeTempDir()
    const managedDir = join(root, 'managed')
    await mkdir(managedDir, { recursive: true })
    await writeFile(join(managedDir, 'managed-settings.json'), '{"disableSideloadFlags":true}')

    const refused = await claudeRefusesMcpConfig(
      {
        servers: [],
        token: null,
        command: 'claude',
        shell: 'posix',
        env: {
          CLAUDE_CODE_MANAGED_SETTINGS_PATH: managedDir,
          CLAUDE_CONFIG_DIR: join(root, 'cfg')
        },
        cwd: root
      },
      'claude'
    )
    expect(refused).toBe(true)
  })
})
