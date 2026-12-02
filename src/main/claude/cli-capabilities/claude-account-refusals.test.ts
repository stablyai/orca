import { afterEach, describe, expect, it } from 'vitest'
import {
  CLAUDE_PLUGIN_DIR_FLAG,
  CLAUDE_PLUGIN_DIRS_ENV,
  createClaudeCliFlagSupport
} from './claude-cli-flag-support'
import {
  createClaudeAccountRefusalStore,
  forgetAccountPluginRefusal,
  getRefusedConfigDirsForHost,
  isAccountPluginRefused,
  LOCAL_CLAUDE_REFUSAL_HOST_KEY,
  recordAccountPluginAllowed,
  recordAccountPluginRefusal,
  resolveClaudeRefusalHostKey
} from './claude-account-refusals'
import { applyWslClaudeAgentViewEnv } from '../../ipc/pty/host-env/claude-agent-view'
import { addOrcaWslInteropEnv } from '../../pty/shell-startup/wsl-orca-env'
import { CLAUDE_REFUSED_CONFIG_DIRS_ENV } from '../../../shared/agent-hook-listener/providers/claude/claude-hook-plugin'

describe('claude account plugin refusals', () => {
  const cleanup: [string, string][] = []
  afterEach(() => {
    for (const [host, folder] of cleanup.splice(0)) {
      forgetAccountPluginRefusal(host, folder)
    }
  })

  it('records, expires, clears, and LRU-caps refusals at 64 entries', () => {
    let now = 1_000
    const store = createClaudeAccountRefusalStore({
      now: () => now,
      ttlMs: 60_000,
      platform: 'win32'
    })

    store.recordAccountPluginRefusal('local', 'C:\\Users\\Dev\\Refused///')
    expect(store.isAccountPluginRefused('local', 'c:/users/dev/refused')).toBe(true)
    expect(store.isAccountPluginRefused('local', '/c/Users/Dev/Refused/')).toBe(true)
    expect(store.getRefusedConfigDirsForHost('local')).toEqual(['C:/Users/Dev/Refused'])

    store.recordAccountPluginAllowed('local', 'c:/users/dev/refused')
    expect(store.isAccountPluginRefused('local', 'C:\\Users\\Dev\\Refused')).toBe(false)
    expect(store.getRefusedConfigDirsForHost('local')).toEqual([])

    store.recordAccountPluginRefusal('local', 'C:\\Users\\Dev\\Refused')
    store.forgetAccountPluginRefusal('local', 'c:/users/dev/refused')
    expect(store.isAccountPluginRefused('local', 'C:\\Users\\Dev\\Refused')).toBe(false)

    store.recordAccountPluginRefusal('local', 'C:\\Users\\Dev\\Expiring')
    now += 60_000
    expect(store.isAccountPluginRefused('local', 'C:\\Users\\Dev\\Expiring')).toBe(false)

    for (let i = 0; i < 64; i++) {
      store.recordAccountPluginRefusal('wsl:ubuntu', `/home/dev/.claude-${i}`)
    }
    expect(store.isAccountPluginRefused('wsl:ubuntu', '/home/dev/.claude-0')).toBe(true)
    store.recordAccountPluginRefusal('wsl:ubuntu', '/home/dev/.claude-64')
    expect(store.getRefusedConfigDirsForHost('wsl:ubuntu')).toHaveLength(64)
    expect(store.isAccountPluginRefused('wsl:ubuntu', '/home/dev/.claude-0')).toBe(true)
    expect(store.isAccountPluginRefused('wsl:ubuntu', '/home/dev/.claude-1')).toBe(false)
    expect(store.isAccountPluginRefused('wsl:ubuntu', '/home/dev/.claude-64')).toBe(true)
  })

  it('feeds the passive refusal store from native-chat observeExit', () => {
    const folder = '/tmp/orca-passive-refusal-observe-exit'
    cleanup.push([LOCAL_CLAUDE_REFUSAL_HOST_KEY, folder])
    const support = createClaudeCliFlagSupport({
      probe: async () => '2.1.94',
      keyOf: async () => null,
      budgetMs: 500,
      now: () => 1_000,
      managedRefusalTtlMs: 60_000
    })

    support.observeExit(
      { command: 'claude', cwd: '/repo', env: { CLAUDE_CONFIG_DIR: folder } },
      new Error(
        `${CLAUDE_PLUGIN_DIR_FLAG.option}, ${CLAUDE_PLUGIN_DIRS_ENV.option} are disabled by your organization's managed settings (disableSideloadFlags)`
      )
    )

    expect(isAccountPluginRefused(LOCAL_CLAUDE_REFUSAL_HOST_KEY, folder)).toBe(true)
    expect(getRefusedConfigDirsForHost(LOCAL_CLAUDE_REFUSAL_HOST_KEY)).toContain(folder)

    recordAccountPluginAllowed(LOCAL_CLAUDE_REFUSAL_HOST_KEY, folder)
    expect(isAccountPluginRefused(LOCAL_CLAUDE_REFUSAL_HOST_KEY, folder)).toBe(false)
  })

  it('preserves user guest CLAUDE_CODE_PLUGIN_DIRS and forwards refused dirs on WSL spawns', () => {
    const distro = 'Ubuntu-Test-Refusal'
    const hostKey = resolveClaudeRefusalHostKey({ isWsl: true, wslDistro: distro })
    const refusedAcct = '/home/dev/.claude-work'
    cleanup.push([hostKey, refusedAcct])

    const bareShellEnv: Record<string, string> = {
      CLAUDE_CONFIG_DIR: '/home/dev/.claude-personal'
    }
    applyWslClaudeAgentViewEnv(
      bareShellEnv,
      { pluginDir: '/home/dev/.orca/agent-view', configDir: '/home/dev/.claude' },
      { wslDistro: distro }
    )
    expect(bareShellEnv.CLAUDE_CODE_PLUGIN_DIRS).toBeUndefined()

    for (const cmd of ['cd /tmp && claude', 'CLAUDE_CONFIG_DIR=/home/dev/.claude-work claude']) {
      const prefixedEnv: Record<string, string> = {
        CLAUDE_CODE_PLUGIN_DIRS: 'C:\\Users\\dev\\win-plugin'
      }
      applyWslClaudeAgentViewEnv(
        prefixedEnv,
        { pluginDir: '/home/dev/.orca/agent-view', configDir: '/home/dev/.claude' },
        { wslDistro: distro, launchCommand: cmd }
      )
      expect(prefixedEnv.CLAUDE_CODE_PLUGIN_DIRS).toBe('/home/dev/.orca/agent-view')
    }

    const allowedEnv: Record<string, string> = {
      CLAUDE_CONFIG_DIR: '/home/dev/.claude-personal',
      CLAUDE_CODE_PLUGIN_DIRS: '~/user-plugin:/home/dev/keep-plugin'
    }
    applyWslClaudeAgentViewEnv(
      allowedEnv,
      { pluginDir: '/home/dev/.orca/agent-view', configDir: '/home/dev/.claude' },
      { wslDistro: distro, launchAgent: 'claude' }
    )
    expect(allowedEnv.CLAUDE_CODE_PLUGIN_DIRS).toBe(
      '~/user-plugin:/home/dev/keep-plugin:/home/dev/.orca/agent-view'
    )
    expect(allowedEnv.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBe('/home/dev/.orca/agent-view')

    recordAccountPluginRefusal(hostKey, refusedAcct)
    const refusedEnv: Record<string, string> = {
      CLAUDE_CONFIG_DIR: refusedAcct,
      CLAUDE_CODE_PLUGIN_DIRS: '/home/dev/user-plugin',
      [CLAUDE_REFUSED_CONFIG_DIRS_ENV]: getRefusedConfigDirsForHost(hostKey).join(':')
    }
    applyWslClaudeAgentViewEnv(
      refusedEnv,
      { pluginDir: '/home/dev/.orca/agent-view', configDir: '/home/dev/.claude' },
      { wslDistro: distro, launchAgent: 'claude' }
    )
    expect(refusedEnv.CLAUDE_CODE_PLUGIN_DIRS).toBe('/home/dev/user-plugin')
    expect(refusedEnv.ORCA_CLAUDE_AGENT_VIEW_PLUGIN_DIR).toBe('/home/dev/.orca/agent-view')

    addOrcaWslInteropEnv(refusedEnv)
    expect(refusedEnv.WSLENV).toContain('CLAUDE_CODE_PLUGIN_DIRS/u')
    expect(refusedEnv.WSLENV).toContain(`${CLAUDE_REFUSED_CONFIG_DIRS_ENV}/u`)
  })
})
