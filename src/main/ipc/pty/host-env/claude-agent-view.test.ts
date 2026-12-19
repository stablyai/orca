import { delimiter } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import { applyClaudeAgentViewEnv, stripInheritedClaudePluginDir } from './claude-agent-view'
import type { BuildPtyHostEnvOptions } from './types'

const USER_DATA_PATH = '/tmp/orca-claude-agent-view-env-case'

function createOpts(): BuildPtyHostEnvOptions {
  return {
    isPackaged: false,
    userDataPath: USER_DATA_PATH,
    selectedCodexHomePath: null,
    agentStatusHooksEnabled: true,
    claudeSubagentNavigationEnabled: true
  }
}

describe('claude-agent-view Windows env case handling', () => {
  const originalPluginDirs = process.env.CLAUDE_CODE_PLUGIN_DIRS

  beforeEach(() => {
    delete process.env.CLAUDE_CODE_PLUGIN_DIRS
  })

  afterEach(() => {
    vi.restoreAllMocks()
    if (originalPluginDirs === undefined) {
      delete process.env.CLAUDE_CODE_PLUGIN_DIRS
    } else {
      process.env.CLAUDE_CODE_PLUGIN_DIRS = originalPluginDirs
    }
  })

  it('reads case-varied CLAUDE_CONFIG_DIR and CLAUDE_CODE_PLUGIN_DIRS on Windows', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const service = getClaudeAgentViewService(USER_DATA_PATH)
    const readSpy = vi.spyOn(service, 'read').mockReturnValue({
      pluginDir: '/orca/agent-view-plugin',
      configDir: '/users/dev/custom-claude'
    })

    const env: Record<string, string> = {
      claude_config_dir: '/users/dev/custom-claude',
      claude_code_plugin_dirs: '/users/dev/my-plugin'
    }
    applyClaudeAgentViewEnv(env, createOpts())

    expect(readSpy).toHaveBeenCalledWith('/users/dev/custom-claude')
    expect(env.CLAUDE_CODE_PLUGIN_DIRS).toBe(
      `/users/dev/my-plugin${delimiter}/orca/agent-view-plugin`
    )
    expect(env.claude_code_plugin_dirs).toBeUndefined()
    expect(env.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBe('/orca/agent-view-plugin')
    expect(env.ORCA_CLAUDE_CONFIG_DIR).toBe('/users/dev/custom-claude')
  })

  it('strips inherited Orca plugin paths from case-varied CLAUDE_CODE_PLUGIN_DIRS on Windows', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const env: Record<string, string> = {
      Claude_Code_Plugin_Dirs: `/users/dev/my-plugin${delimiter}/old/orca-plugin`,
      ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR: '/old/orca-plugin'
    }

    stripInheritedClaudePluginDir(env, 'ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR')

    expect(env.CLAUDE_CODE_PLUGIN_DIRS).toBe('/users/dev/my-plugin')
    expect(env.Claude_Code_Plugin_Dirs).toBeUndefined()
  })

  it('keeps CLAUDE_CONFIG_DIR and CLAUDE_CODE_PLUGIN_DIRS lookup case-sensitive on POSIX', () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    const service = getClaudeAgentViewService(USER_DATA_PATH)
    const readSpy = vi.spyOn(service, 'read').mockReturnValue({
      pluginDir: '/orca/agent-view-plugin',
      configDir: '/users/dev/.claude'
    })

    const env: Record<string, string> = {
      claude_config_dir: '/users/dev/custom-claude',
      claude_code_plugin_dirs: '/users/dev/my-plugin'
    }
    applyClaudeAgentViewEnv(env, createOpts())

    expect(readSpy).toHaveBeenCalledWith(undefined)
    expect(env.CLAUDE_CODE_PLUGIN_DIRS).toBe('/orca/agent-view-plugin')
    expect(env.claude_code_plugin_dirs).toBe('/users/dev/my-plugin')
  })
})
