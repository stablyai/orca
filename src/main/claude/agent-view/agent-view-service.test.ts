import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CLAUDE_AGENT_VIEW_COMMAND } from '../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view'
import { reconcileClaudeAgentViewConfig } from './agent-view-config'
import { ensureClaudeAgentViewPluginAsync } from './agent-view-plugin'
import { ClaudeAgentViewService } from './agent-view-service'

let root: string
let bindings: string
let onPath: boolean
let service: ClaudeAgentViewService
type Settings = Parameters<ClaudeAgentViewService['reconcile']>[0]
const cli: Settings = {
  agentHookAdmission: { version: 3, phase: 'settled' },
  agentDefaultSurface: 'terminal'
}
const chat: Settings = { ...cli, agentDefaultSurface: 'chat' }
let live: Settings

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-view-'))
  bindings = join(root, 'keybindings.json')
  vi.stubEnv('HOME', root)
  vi.stubEnv('USERPROFILE', root)
  vi.stubEnv('CLAUDE_CONFIG_DIR', root)
  onPath = true
  live = cli
  service = new ClaudeAgentViewService(root, {
    loginEnv: async () => ({ CLAUDE_CONFIG_DIR: root }),
    claudeOnPath: async () => onPath,
    listProfiles: async () => [],
    reconcileConfig: reconcileClaudeAgentViewConfig,
    ensurePlugin: ensureClaudeAgentViewPluginAsync
  })
  service.setSettingsReader(() => live)
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

it('rejects an older settings completion after switching to Chat and permits a later CLI enable', async () => {
  live = chat
  await service.reconcile(chat)
  await service.reconcile(cli)
  expect(existsSync(bindings)).toBe(false)
  expect(existsSync(join(root, 'claude-agent-view'))).toBe(false)
  live = cli
  await service.reconcile(cli)
  expect(readFileSync(bindings, 'utf8')).toContain(CLAUDE_AGENT_VIEW_COMMAND)
  live = chat
  expect(service.read(root)).toBeUndefined()
})

it('finishes an existing user’s queued disable even when an immediate enable cannot find Claude', async () => {
  live = {}
  await service.reconcile(live)
  expect(readFileSync(bindings, 'utf8')).toContain(CLAUDE_AGENT_VIEW_COMMAND)
  onPath = false
  const disabling = service.reconcile({ claudeSubagentNavigationEnabled: false })
  await Promise.all([disabling, service.reconcile(live)])
  expect(readFileSync(bindings, 'utf8')).not.toContain(CLAUDE_AGENT_VIEW_COMMAND)
})

it('runs a legacy enable before disable and cleans up its newly discovered custom home', async () => {
  const custom = join(root, 'custom')
  const shortcut = join(custom, 'keybindings.json')
  live = { agentDefaultEnv: { claude: { CLAUDE_CONFIG_DIR: custom } } }
  const enabling = service.reconcile(live)
  live = { claudeSubagentNavigationEnabled: false }
  const disabling = service.reconcile(live)
  await enabling
  expect(readFileSync(shortcut, 'utf8')).toContain(CLAUDE_AGENT_VIEW_COMMAND)
  await disabling
  expect(readFileSync(shortcut, 'utf8')).not.toContain(CLAUDE_AGENT_VIEW_COMMAND)
})
