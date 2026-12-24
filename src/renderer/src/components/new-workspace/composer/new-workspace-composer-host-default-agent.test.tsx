// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type React from 'react'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { AgentLaunchPreferences } from '@/runtime/agent-launch-settings/host-agent-launch-preferences-resource'
import type * as Transport from '@/runtime/agent-launch-settings/agent-launch-settings-transport'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'

type HostPreferences = Pick<AgentLaunchPreferences, 'defaultTuiAgent' | 'disabledTuiAgents'>

// A paired server's Default agent (Settings → Agents, that host) against this computer's default.
const host = vi.hoisted(() => {
  const preferences: HostPreferences = { defaultTuiAgent: undefined, disabledTuiAgents: undefined }
  return {
    preferences,
    inherited: false,
    contextKey: 'server',
    offered: new Set<string>(),
    detected: new Set<string>(),
    submitQuick: vi.fn(async () => {}),
    mutateHostSettings: vi.fn(async () => ({})),
    updateSettings: vi.fn(async () => {})
  }
})

vi.mock('@/components/agent/launch-menu/use-new-tab-agent-menu-rows', () => ({
  useAgentMenuObservation: () => ({
    model: {
      state: 'settled',
      pickerContext: { executionHostId: 'runtime:server', pairingRevision: 2, runtimeId: 'rt' }
    },
    hostCapabilities: [],
    hostOnline: true,
    preferences: { agentLaunchChoices: {}, ...host.preferences },
    preferencesPending: false,
    preferencesInherited: host.inherited,
    contextKey: host.contextKey,
    selectionFor: (agent: TuiAgent | null, surface?: string) => ({
      ready: agent === null || host.detected.has(agent),
      choice: { agent, surface }
    })
  })
}))
vi.mock(
  '@/runtime/agent-launch-settings/agent-launch-settings-transport',
  async (importOriginal) => ({
    ...(await importOriginal<typeof Transport>()),
    mutateHostAgentLaunchSettings: host.mutateHostSettings
  })
)
vi.mock('@/lib/agent-session/launch/inventory/host-chat-program-acquisition', () => ({
  useAgentsOfferedForLaunch: () => host.offered
}))
vi.mock('@/lib/agent-session/launch/inventory/host-chat-program', () => ({
  agentChoicePending: () => false
}))
vi.mock('@/hooks/useComposerState', () => ({
  useComposerState: () => ({
    cardProps: {
      detectedAgentIds: host.detected,
      agentRows: {
        target: { workspace: { kind: 'worktree', repoId: 'r', executionHostId: 'runtime:server' } }
      },
      projectOptions: [],
      selectedRepoIsGit: true,
      name: '',
      note: '',
      smartNameSelection: null
    },
    composerRef: { current: null },
    onComposerNodeChange: () => {},
    nameInputRef: { current: null },
    submitQuick: host.submitQuick,
    createDisabled: false,
    selectAddedProjectRepo: () => {},
    selectAddedProjectGroup: () => {}
  })
}))
vi.mock('@/components/new-workspace/composer/NewWorkspaceComposerCard', () => ({
  default: ({
    quickAgent,
    defaultTuiAgent,
    onSetDefaultAgent,
    onQuickAgentChange,
    onCreate
  }: {
    quickAgent: TuiAgent | null
    defaultTuiAgent: TuiAgent | 'blank' | null | undefined
    onSetDefaultAgent: (next: TuiAgent | 'blank') => void
    onQuickAgentChange: (agent: TuiAgent, surface?: 'terminal' | 'chat') => void
    onCreate: () => void
  }) => (
    <>
      <button
        type="button"
        data-quick-agent={quickAgent ?? ''}
        data-default-agent={defaultTuiAgent ?? ''}
        onClick={onCreate}
      >
        Create
      </button>
      <button type="button" onClick={() => onSetDefaultAgent(quickAgent ?? 'blank')}>
        Set as default
      </button>
      <button type="button" onClick={() => onQuickAgentChange('codex', 'terminal')}>
        Pick Codex
      </button>
    </>
  )
}))
vi.mock('@/components/ui/dialog', () => {
  const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>
  return {
    Dialog: Pass,
    DialogContent: Pass,
    DialogHeader: Pass,
    DialogTitle: Pass,
    DialogDescription: Pass
  }
})
vi.mock('../project-selection/use-composer-hosted-add-project', () => ({
  useComposerHostedAddProject: () => ({ addProjectOpen: false, nestedDialogCount: 0 })
}))

const { default: NewWorkspaceComposerModal } = await import('./NewWorkspaceComposerModal')

beforeEach(() => {
  host.inherited = false
  host.contextKey = 'server'
  host.offered = new Set(['claude', 'codex'])
  host.detected = new Set(['claude', 'codex'])
  useAppStore.setState({
    activeModal: 'new-workspace-composer',
    modalData: {},
    settings: { ...getDefaultSettings('/home'), defaultTuiAgent: 'claude', disabledTuiAgents: [] },
    updateSettings: host.updateSettings
  })
})

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.clearAllMocks()
})

async function createWith(preferences: HostPreferences): Promise<string | null> {
  host.preferences = preferences
  render(<NewWorkspaceComposerModal />)
  const create = screen.getByRole('button', { name: 'Create' })
  const shown = create.getAttribute('data-quick-agent')
  await act(async () => fireEvent.click(create))
  expect(host.submitQuick).toHaveBeenCalledWith(shown || null, expect.anything())
  return shown
}

it("preselects and launches the paired server's default agent, not this computer's", async () => {
  expect(await createWith({ defaultTuiAgent: 'codex', disabledTuiAgents: [] })).toBe('codex')
})

it("keeps this computer's default while the server's preferences are inherited", async () => {
  host.inherited = true
  expect(await createWith({ defaultTuiAgent: 'codex', disabledTuiAgents: [] })).toBe('claude')
})

it("falls back as before when the server's default is disabled or not installed there", async () => {
  expect(await createWith({ defaultTuiAgent: 'codex', disabledTuiAgents: ['codex'] })).toBe(
    'claude'
  )
  cleanup()
  host.offered = new Set(['claude'])
  host.detected = new Set(['claude'])
  expect(await createWith({ defaultTuiAgent: 'codex', disabledTuiAgents: [] })).toBe('claude')
})

/** Publishes new host facts and re-renders the open composer over them. */
function observeHost(next: {
  agents: string[]
  contextKey?: string
  disabledTuiAgents?: TuiAgent[]
}): void {
  host.offered = host.detected = new Set(next.agents)
  host.contextKey = next.contextKey ?? 'server'
  host.preferences = {
    defaultTuiAgent: 'claude',
    disabledTuiAgents: next.disabledTuiAgents ?? []
  }
  act(() => useAppStore.setState({ modalData: {} }))
}

it.each([[[]], [['claude']]])(
  'keeps a picked agent and its surface while detection reports only %j',
  async (partial: string[]) => {
    host.preferences = { defaultTuiAgent: 'claude', disabledTuiAgents: [] }
    render(<NewWorkspaceComposerModal />)
    const create = screen.getByRole('button', { name: 'Create' })
    fireEvent.click(screen.getByRole('button', { name: 'Pick Codex' }))

    observeHost({ agents: partial })
    expect(create.getAttribute('data-quick-agent')).toBe('codex')
    await act(async () => fireEvent.click(create))
    expect(host.submitQuick).not.toHaveBeenCalled()

    observeHost({ agents: ['claude', 'codex'] })
    await act(async () => fireEvent.click(create))
    expect(host.submitQuick).toHaveBeenCalledWith(
      'codex',
      expect.objectContaining({ launchChoice: { agent: 'codex', surface: 'terminal' } })
    )
  }
)

it('falls back on a target that lacks the picked agent, and restores the pick after it', () => {
  host.preferences = { defaultTuiAgent: 'claude', disabledTuiAgents: [] }
  render(<NewWorkspaceComposerModal />)
  const create = screen.getByRole('button', { name: 'Create' })
  fireEvent.click(screen.getByRole('button', { name: 'Pick Codex' }))

  observeHost({ agents: ['claude'], contextKey: 'other-server' })
  expect(create.getAttribute('data-quick-agent')).toBe('claude')

  observeHost({ agents: ['claude', 'codex'] })
  expect(create.getAttribute('data-quick-agent')).toBe('codex')

  observeHost({ agents: ['claude', 'codex'], disabledTuiAgents: ['codex'] })
  expect(create.getAttribute('data-quick-agent')).toBe('claude')
})

it("marks the paired server's default and saves a new default to that server", async () => {
  host.preferences = { defaultTuiAgent: 'codex', disabledTuiAgents: [] }
  render(<NewWorkspaceComposerModal />)
  const create = screen.getByRole('button', { name: 'Create' })
  expect(create.getAttribute('data-quick-agent')).toBe('codex')
  expect(create.getAttribute('data-default-agent')).toBe('codex')
  fireEvent.click(screen.getByRole('button', { name: 'Set as default' }))
  expect(host.mutateHostSettings).toHaveBeenCalledWith(
    { environmentId: 'server', pairingRevision: 2, runtimeId: 'rt' },
    { type: 'default', agent: 'codex' }
  )
  expect(host.updateSettings).not.toHaveBeenCalled()
})

it("marks and saves this computer's default while the server's preferences are inherited", async () => {
  host.inherited = true
  host.preferences = { defaultTuiAgent: 'codex', disabledTuiAgents: [] }
  render(<NewWorkspaceComposerModal />)
  expect(screen.getByRole('button', { name: 'Create' }).getAttribute('data-default-agent')).toBe(
    'claude'
  )
  fireEvent.click(screen.getByRole('button', { name: 'Set as default' }))
  expect(host.updateSettings).toHaveBeenCalledWith({
    defaultTuiAgent: 'claude',
    newWorkspaceSetupOnly: false,
    defaultCustomAcpAgent: null
  })
  expect(host.mutateHostSettings).not.toHaveBeenCalled()
})

it('asks to update a paired server too old to save its agent launch settings', async () => {
  const toastError = vi.spyOn(toast, 'error')
  host.mutateHostSettings.mockRejectedValueOnce(new Error('agent_launch_settings_unsupported'))
  host.preferences = { defaultTuiAgent: 'codex', disabledTuiAgents: [] }
  render(<NewWorkspaceComposerModal />)
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Set as default' })))
  expect(toastError).toHaveBeenCalledWith('Update this server to edit its agent launch settings.')
  expect(host.updateSettings).not.toHaveBeenCalled()
  toastError.mockRestore()
})
