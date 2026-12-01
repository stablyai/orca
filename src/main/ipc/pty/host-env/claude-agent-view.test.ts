import { beforeEach, describe, expect, it, vi } from 'vitest'

const refusals = vi.hoisted(() => {
  const probed: { host: string; folder: string; explicit: boolean }[] = []
  return { probed, refused: new Set<string>() }
})

vi.mock('../../../claude/cli-capabilities/claude-account-refusals', () => ({
  claudeAccountRefusals: {
    ensureProbed: (host: string, account: { folder: string; explicit: boolean }) =>
      refusals.probed.push({ host, ...account }),
    isRefused: (host: string, account: { folder: string }) =>
      refusals.refused.has(`${host}\n${account.folder}`),
    refusedFolders: () => []
  }
}))

import { rememberWslHome } from '../../../wsl/discovery/wsl-home-cache'
import { wslClaudeProfile } from '../../../claude-accounts/profiles/wsl/claude-profile-wsl-paths'
import { applyWslClaudeRefusedConfigDirsEnv } from './claude-agent-view'

const view = { pluginDir: '/home/u/.orca/view', configDir: '/home/u/.claude', distro: 'Ubuntu' }
const selection = {
  claudeAccountSelection: {
    activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: { Ubuntu: 'acct' } }
  }
}

describe('WSL Claude refusal env', () => {
  beforeEach(() => {
    refusals.probed.length = 0
    refusals.refused.clear()
    rememberWslHome('Ubuntu', '\\\\wsl.localhost\\Ubuntu\\home\\u')
  })

  it('probes the selected profile and keeps the pane its own plugins either way', () => {
    const allowed: Record<string, string> = { CLAUDE_CODE_PLUGIN_DIRS: '/home/u/mine' }
    applyWslClaudeRefusedConfigDirsEnv(allowed, view, selection)
    const [probe] = refusals.probed
    expect(probe.host).toBe('wsl:Ubuntu')
    expect(probe.explicit).toBe(true)
    expect(probe.folder).toBe(wslClaudeProfile('/home/u', 'Ubuntu', 'acct').profile.home)
    expect(allowed.CLAUDE_CODE_PLUGIN_DIRS).toBe('/home/u/mine:/home/u/.orca/view')

    refusals.refused.add(`wsl:Ubuntu\n${probe.folder}`)
    const refused: Record<string, string> = {
      CLAUDE_CODE_PLUGIN_DIRS: '/home/u/mine:/home/u/.orca/view'
    }
    applyWslClaudeRefusedConfigDirsEnv(refused, view, selection)
    expect(refused.CLAUDE_CODE_PLUGIN_DIRS).toBe('/home/u/mine')
  })
})
