import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_HOOK_TARGETS,
  type AgentHookInstallStatus,
  type AgentHookTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import type { AgentHookConsent } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'

type Calls = { installed: string[]; refreshed: string[]; removed: string[]; present: Set<string> }
const calls = vi.hoisted((): Calls => ({
  installed: [],
  refreshed: [],
  removed: [],
  present: new Set()
}))

function status(agent: AgentHookTarget, present: boolean): AgentHookInstallStatus {
  return {
    agent,
    state: present ? 'installed' : 'not_installed',
    configPath: `/home/${agent}.json`,
    managedHooksPresent: present,
    detail: null
  }
}

vi.mock('./managed-agent-hook-registry', async () => {
  const { AGENT_HOOK_TARGETS: agents } =
    await import('../../../shared/agent-hook-listener/configuration/agent-hook-types')
  return {
    MANAGED_AGENT_HOOK_INSTALLERS: agents.map((agent) => [
      agent,
      () => {
        calls.installed.push(agent)
        return status(agent, true)
      }
    ]),
    MANAGED_AGENT_HOOK_SCRIPT_REFRESHERS: agents.map((agent) => [
      agent,
      async () => {
        calls.refreshed.push(agent)
      }
    ]),
    MANAGED_AGENT_HOOK_REMOVERS: agents.map((agent) => [
      agent,
      () => {
        calls.removed.push(agent)
        return status(agent, false)
      }
    ]),
    MANAGED_AGENT_HOOK_ASYNC_REMOVERS: [],
    MANAGED_AGENT_HOOK_STATUS_READERS: agents.map((agent) => [
      agent,
      () => status(agent, calls.present.has(agent))
    ])
  }
})

// The worker runs the same readers; here they run in-process against the mocked registry.
vi.mock(
  '../../codex/trust/project-trust/codex-project-trust-worker-client',
  async (importOriginal) => {
    const { readAgentHookStatusesHere } = await import('./managed-agent-hook-worker-status')
    return {
      ...(await importOriginal<object>()),
      readAgentHookStatusesOffMain: async (agents: AgentHookTarget[]) =>
        readAgentHookStatusesHere(agents),
      readCodexHookStatusOffMain: async () => readAgentHookStatusesHere(['codex'])[0]
    }
  }
)
vi.mock('./local-agent-cli-presence', () => ({
  detectLocalManagedAgentCliPresence: async (targets: { agent: string }[]) =>
    Object.fromEntries(targets.map((t) => [t.agent, { state: 'found' }]))
}))

vi.mock('../../claude/cli-capabilities/claude-hook-event-versions', () => ({
  probeClaudeCliVersion: async () => null
}))

vi.mock('./install-telemetry', () => ({ recordManagedHookInstallFailure: () => {} }))
vi.mock('electron', () => ({ ipcMain: { handle: () => {} } }))
vi.mock('../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ reconcile: async () => {} })
}))
vi.mock('../../../shared/app-lifecycle/app-environment', () => ({
  getAppEnvironment: () => ({ isPackaged: () => false })
}))

const { applyAgentStatusHooksEnabled, installManagedAgentHooks } =
  await import('./managed-agent-hook-controls')
const { reconcileStartupManagedAgentHooks } = await import('./managed-agent-hook-startup')
const { createAgentHookConsentService } = await import('./agent-hook-consent-service')
const { RuntimeClientSettingsController } =
  await import('../../runtime/client/settings/runtime-client-settings')

beforeEach(() => {
  calls.installed = []
  calls.refreshed = []
  calls.removed = []
  calls.present = new Set()
})

const consent: AgentHookConsent = { claude: 'granted', codex: 'declined' }
const settings = { agentStatusHooksEnabled: true, disabledTuiAgents: [], agentHookConsent: consent }

describe('agent hook consent', () => {
  it('never installs an undecided or declined agent or refreshes a declined one, on any install path', async () => {
    await installManagedAgentHooks(settings)
    await applyAgentStatusHooksEnabled(true, settings, { userInitiated: true })
    await installManagedAgentHooks(settings, { agents: [...AGENT_HOOK_TARGETS] })

    expect(new Set(calls.installed)).toEqual(new Set(['claude']))
    // Refreshers only migrate entries Orca already owns, so undecided agents' old forms still update.
    expect(new Set(calls.refreshed)).toEqual(
      new Set(AGENT_HOOK_TARGETS.filter((agent) => agent !== 'codex'))
    )
    expect(calls.removed).toEqual([])
  })

  it('startup adopts present hooks as granted and never removes anything', async () => {
    calls.present = new Set(['claude', 'codex', 'cursor'])
    const declinedCodex: AgentHookConsent = { codex: 'declined' }
    let current = { ...settings, agentHookConsent: declinedCodex }
    reconcileStartupManagedAgentHooks({
      getSettings: () => current,
      writeConsent: (agentHookConsent) => {
        current = { ...current, agentHookConsent }
      },
      isQuitting: () => false,
      shouldHydrateShellPath: false
    })
    await vi.waitFor(() => expect(calls.installed.length).toBeGreaterThan(0))

    // Undecided agents with hooks are adopted; an earlier "declined" is never overturned.
    expect(current.agentHookConsent).toEqual({
      claude: 'granted',
      codex: 'declined',
      cursor: 'granted'
    })
    expect(new Set(calls.installed)).toEqual(new Set(['claude', 'cursor']))
    expect(calls.removed).toEqual([])
  })

  it('a server startup installs every unasked agent as before, keeping a decline', async () => {
    const codexDeclined: AgentHookConsent = { codex: 'declined' }
    let current: GlobalSettings = {
      ...getDefaultSettings('/home'),
      ...settings,
      agentHookConsent: codexDeclined,
      agentHookDismissed: { claude: true }
    }
    reconcileStartupManagedAgentHooks({
      getSettings: () => current,
      writeConsent: (agentHookConsent) => {
        current = { ...current, agentHookConsent }
      },
      isQuitting: () => false,
      shouldHydrateShellPath: false,
      grantUnasked: true
    })
    await vi.waitFor(() => expect(calls.installed.length).toBe(AGENT_HOOK_TARGETS.length - 1))

    expect(new Set(calls.installed)).toEqual(
      new Set(AGENT_HOOK_TARGETS.filter((agent) => agent !== 'codex'))
    )
    expect(current.agentHookConsent?.codex).toBe('declined')
    expect(calls.removed).toEqual([])
  })

  it('local serve (desktop profile) never installs an undecided agent or records an approval', async () => {
    const { orcadGrantsUnaskedAgentHooks } =
      await import('../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env')
    expect(orcadGrantsUnaskedAgentHooks({ ORCA_SERVE_DESKTOP_PROFILE: '1' })).toBe(false)
    expect(orcadGrantsUnaskedAgentHooks({})).toBe(true)

    const undecided: AgentHookConsent = {}
    let current = { ...settings, agentHookConsent: undecided }
    const writes: AgentHookConsent[] = []
    await reconcileStartupManagedAgentHooks({
      getSettings: () => current,
      writeConsent: (agentHookConsent) => {
        writes.push(agentHookConsent)
        current = { ...current, agentHookConsent }
      },
      isQuitting: () => false,
      shouldHydrateShellPath: false,
      grantUnasked: orcadGrantsUnaskedAgentHooks({ ORCA_SERVE_DESKTOP_PROFILE: '1' })
    })
    expect(calls.installed).toEqual([])
    expect(writes).toEqual([])
  })

  it('offers an undecided agent and a decline never leaves hooks, with a class-backed store', async () => {
    // Why a class: the real Store reads `this`, which a detached method reference loses.
    class Store {
      private settings: GlobalSettings = {
        ...getDefaultSettings('/home'),
        ...settings,
        agentHookConsent: {}
      }
      getSettings() {
        return this.settings
      }
      updateSettings(updates: Partial<GlobalSettings>) {
        this.settings = { ...this.settings, ...updates }
      }
    }
    calls.present = new Set(['cursor'])
    const store = new Store()
    const service = createAgentHookConsentService(store, { shouldHydrateShellPath: false })

    expect((await service.resolveOffer('claude')).ask).toBe(true)
    service.dismiss('claude')
    expect((await service.resolveOffer('claude')).ask).toBe(true)
    const grant = service.decide(['claude'], 'granted')
    const decline = service.decide(['claude'], 'declined')
    await Promise.all([grant, decline])

    // An offer reads only its own agent's config; startup adoption owns the others (cursor).
    expect(store.getSettings().agentHookConsent).toEqual({ claude: 'declined' })
    expect(calls.removed.at(-1)).toBe('claude')
    expect((await service.resolveOffer('claude')).ask).toBe(false)
  })

  it("a paired client's Install and Remove change hooks on the host, which reports its answers", async () => {
    const { decidePairedClientAgentHooks } = await import('./agent-hook-consent-service-instance')
    let current: GlobalSettings = {
      ...getDefaultSettings('/home'),
      ...settings,
      agentHookConsent: {}
    }
    const store = {
      getSettings: () => current,
      updateSettings: (updates: Partial<GlobalSettings>) => {
        current = { ...current, ...updates }
      },
      runDurableMutation: async () => {
        throw new Error('unused by settings reads')
      }
    }
    const host = new RuntimeClientSettingsController(store)

    await decidePairedClientAgentHooks(store, 'claude', 'granted')
    expect(calls.installed).toEqual(['claude'])
    expect(host.get().agentHookConsent).toEqual({ claude: 'granted' })

    calls.present = new Set(['claude'])
    await decidePairedClientAgentHooks(store, 'claude', 'declined')
    expect(calls.removed).toEqual(['claude'])
    expect(host.get().agentHookConsent).toEqual({ claude: 'declined' })
  })
})
