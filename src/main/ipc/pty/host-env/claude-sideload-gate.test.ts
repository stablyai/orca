import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import { claudeRefusesMcpConfig } from '../../../mcp-servers/terminal/terminal-mcp-delivery'
import { applyClaudeAgentViewEnv } from './claude-agent-view'
import type { BuildPtyHostEnvOptions } from '../../../pty/host-env/types'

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
