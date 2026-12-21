import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CLAUDE_AGENT_VIEW_COMMAND } from '../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view'
import { reconcileClaudeAgentViewConfig } from './agent-view-config'
import { ensureClaudeAgentViewPluginAsync } from './agent-view-plugin'
import { ClaudeAgentViewService } from './agent-view-service'

let root: string
type Settings = Parameters<ClaudeAgentViewService['reconcile']>[0]
const cli: Settings = {
  agentHookAdmission: { version: 3, phase: 'settled' },
  agentDefaultSurface: 'terminal'
}
const chat: Settings = { ...cli, agentDefaultSurface: 'chat' }

let service: ClaudeAgentViewService
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-view-'))
  vi.stubEnv('HOME', root)
  vi.stubEnv('USERPROFILE', root)
  vi.stubEnv('CLAUDE_CONFIG_DIR', root)
  service = new ClaudeAgentViewService(root, {
    loginEnv: async () => ({ CLAUDE_CONFIG_DIR: root }),
    claudeOnPath: async () => true,
    listProfiles: async () => [],
    reconcileConfig: reconcileClaudeAgentViewConfig,
    ensurePlugin: ensureClaudeAgentViewPluginAsync
  })
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

it('skips Chat enables without queuing and still cleans up a queued CLI home in Chat', async () => {
  const idle = service.ready()
  await service.reconcile(chat)
  expect(service.ready()).toBe(idle)
  expect(existsSync(join(root, 'keybindings.json'))).toBe(false)
  expect(existsSync(join(root, 'claude-agent-view'))).toBe(false)

  const custom = join(root, 'custom')
  const shortcut = join(custom, 'keybindings.json')
  const enabling = service.reconcile({
    ...cli,
    agentDefaultEnv: { claude: { CLAUDE_CONFIG_DIR: custom } }
  })
  const disabling = service.reconcile({ ...chat, claudeSubagentNavigationEnabled: false })
  await enabling
  expect(readFileSync(shortcut, 'utf8')).toContain(CLAUDE_AGENT_VIEW_COMMAND)
  await disabling
  expect(readFileSync(shortcut, 'utf8')).not.toContain(CLAUDE_AGENT_VIEW_COMMAND)
})
