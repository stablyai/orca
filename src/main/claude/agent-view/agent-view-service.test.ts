import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CLAUDE_AGENT_VIEW_COMMAND } from '../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view'
import { markerName } from './agent-view-binding-plan'
import { reconcileClaudeAgentViewConfig } from './agent-view-config'
import { ClaudeAgentViewService } from './agent-view-service'

describe('ClaudeAgentViewService v3 mode gating', () => {
  let root = ''
  let configDir = ''

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-agent-view-v3-'))
    configDir = join(root, 'claude-config')
    mkdirSync(configDir, { recursive: true })
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('preserves a queued navigation disable when a denied Chat enable arrives and aborts a stale CLI enable inside reconcileConfig (finding 5)', async () => {
    let holdListProfiles = false
    const listProfilesEntered = Promise.withResolvers<void>()
    const releaseListProfiles = Promise.withResolvers<string[]>()
    const v3 = {
      agentHookAdmission: { version: 3, phase: 'settled' } as const,
      agentDefaultEnv: { claude: { CLAUDE_CONFIG_DIR: configDir } }
    }

    const service = new ClaudeAgentViewService(root, {
      loginEnv: async () => ({ CLAUDE_CONFIG_DIR: configDir }),
      claudeOnPath: async () => true,
      listProfiles: () => {
        if (!holdListProfiles) {
          return Promise.resolve([])
        }
        listProfilesEntered.resolve()
        return releaseListProfiles.promise
      },
      reconcileConfig: reconcileClaudeAgentViewConfig,
      ensurePlugin: async () => join(root, 'plugin')
    })

    // Enable in CLI mode -> creates owned marker and keybindings on disk.
    await service.reconcile({ ...v3, agentDefaultSurface: 'terminal' })
    const keybindingsPath = join(configDir, 'keybindings.json')
    const markerPath = join(configDir, markerName)
    expect(existsSync(markerPath)).toBe(true)
    expect(readFileSync(keybindingsPath, 'utf8')).toContain(CLAUDE_AGENT_VIEW_COMMAND)

    // Switch to Chat, start navigation off while listProfiles is pending, then turn navigation back on in Chat.
    await service.reconcile({ ...v3, agentDefaultSurface: 'chat' })
    holdListProfiles = true
    const disableRun = service.reconcile({
      ...v3,
      agentDefaultSurface: 'chat',
      claudeSubagentNavigationEnabled: false
    })
    await listProfilesEntered.promise
    const deniedReenable = service.reconcile({
      ...v3,
      agentDefaultSurface: 'chat',
      claudeSubagentNavigationEnabled: true
    })
    releaseListProfiles.resolve([])
    await Promise.all([disableRun, deniedReenable])
    // Queued disable must have completed cleanup rather than being cancelled by the denied enable.
    expect(readFileSync(keybindingsPath, 'utf8')).not.toContain(CLAUDE_AGENT_VIEW_COMMAND)

    // Switching to Chat after a CLI enable enters reconcileConfig must abort before publishing files.
    const freshDir = join(root, 'fresh-claude-config')
    mkdirSync(freshDir, { recursive: true })
    let allow = true
    await reconcileClaudeAgentViewConfig(join(freshDir, 'settings.json'), true, () => {
      const current = allow
      allow = false
      return current
    })
    expect(existsSync(join(freshDir, markerName))).toBe(false)
    expect(existsSync(join(freshDir, 'keybindings.json'))).toBe(false)
  })
})
