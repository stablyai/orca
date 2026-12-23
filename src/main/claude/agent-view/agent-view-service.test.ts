import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CLAUDE_AGENT_VIEW_COMMAND } from '../../../shared/agent-hook-listener/providers/claude/view/claude-agent-view'
import { startAgentHookBirthProof } from '../../agent-hooks/installation/agent-hook-birth-proof'
import { reconcileClaudeAgentViewConfig } from './agent-view-config'
import { ensureClaudeAgentViewPluginAsync } from './agent-view-plugin'
import { ClaudeAgentViewService } from './agent-view-service'

let root: string
type Settings = Parameters<ClaudeAgentViewService['reconcile']>[0]
const selected: Settings = {
  agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds: ['claude'] }
}
const sibling: Settings = {
  agentHookAdmission: { version: 3, phase: 'settled', selectedHookIds: ['codex'] }
}

let service: ClaudeAgentViewService
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-view-'))
  vi.stubEnv('HOME', root)
  vi.stubEnv('USERPROFILE', root)
  vi.stubEnv('CLAUDE_CONFIG_DIR', root)
  service = createService()
})

function createService() {
  return new ClaudeAgentViewService(root, {
    loginEnv: async () => ({ CLAUDE_CONFIG_DIR: root }),
    claudeOnPath: async () => true,
    listProfiles: async () => [],
    reconcileConfig: reconcileClaudeAgentViewConfig,
    ensurePlugin: ensureClaudeAgentViewPluginAsync
  })
}

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

it('leaves navigation untouched until Claude is selected and reconciles once on release', async () => {
  const marker = join(root, 'orca-agent-view.json')
  const pending = JSON.stringify({
    owner: 'stablyai/orca/claude-agent-view',
    cleanupPending: true,
    setup: 'pending'
  })
  writeFileSync(marker, pending)
  const idle = service.ready()
  await service.reconcile({
    agentStatusHooksEnabled: false,
    agentHookAdmission: { version: 3, phase: 'waiting' }
  })
  await service.reconcile({
    agentStatusHooksEnabled: false,
    agentHookAdmission: { version: 3, phase: 'awaiting_launch', autoOff: true }
  })
  await service.reconcile(sibling)
  expect(service.ready()).toBe(idle)
  expect(readFileSync(marker, 'utf8')).toBe(pending)
  expect(existsSync(join(root, 'claude-agent-view'))).toBe(false)

  const release = service.reconcile(selected)
  expect(service.reconcile(selected)).toBe(release)
  await release
  const shortcut = join(root, 'keybindings.json')
  expect(readFileSync(shortcut, 'utf8')).toContain(CLAUDE_AGENT_VIEW_COMMAND)
  expect(service.read()?.configDir).toBe(root)
  await service.reconcile(sibling)
  expect(readFileSync(shortcut, 'utf8')).not.toContain(CLAUDE_AGENT_VIEW_COMMAND)
  expect(service.read()).toBeUndefined()
})

it.each<Settings>([sibling, { agentHookAdmission: { version: 3, phase: 'waiting' } }])(
  'removes an owned shortcut after restart during $agentHookAdmission.phase',
  async (settings) => {
    await service.reconcile(selected)
    const shortcut = join(root, 'keybindings.json')
    expect(readFileSync(shortcut, 'utf8')).toContain(CLAUDE_AGENT_VIEW_COMMAND)
    await createService().reconcile({ ...settings, claudeSubagentNavigationEnabled: false })
    expect(readFileSync(shortcut, 'utf8')).not.toContain(CLAUDE_AGENT_VIEW_COMMAND)
  }
)

it('keeps saved-profile navigation and explicit removal through a queued enable', async () => {
  const custom = join(root, 'custom')
  const shortcut = join(custom, 'keybindings.json')
  const settings = { agentDefaultEnv: { claude: { CLAUDE_CONFIG_DIR: custom } } }
  const proof = startAgentHookBirthProof(
    { profileBornThisLoad: true, updateSettingsAndFlush: async () => {} },
    { active: true, rootTrace: 'absent', readFootprint: async () => 'present' }
  )
  const idle = service.ready()
  expect(service.reconcile(settings)).toBe(idle)
  await proof
  const enabling = service.reconcile(settings)
  const disabling = service.reconcile({ agentStatusHooksEnabled: false })
  await enabling
  expect(readFileSync(shortcut, 'utf8')).toContain(CLAUDE_AGENT_VIEW_COMMAND)
  await disabling
  expect(readFileSync(shortcut, 'utf8')).not.toContain(CLAUDE_AGENT_VIEW_COMMAND)
})
