// @vitest-environment happy-dom

import { useState, type ReactNode } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AgentSessionContinuationDialog } from '@/components/agent-session-continuation/AgentSessionContinuationDialog'
import { AgentLaunchPicker } from './AgentLaunchPicker'
import {
  useAgentMenuObservation,
  useNewTabAgentMenuRows
} from './launch-menu/use-new-tab-agent-menu-rows'
import {
  useAgentLaunchPickerInventorySource,
  useAgentPickerInventoryEntries
} from './use-agent-launch-picker-inventory'
import type { NewTabAgentMenuModel } from './launch-menu/new-tab-agent-menu-model'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { useAppStore } from '@/store'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'

const noop = async () => []

function settledModel(
  rows: Extract<NewTabAgentMenuModel, { state: 'settled' }>['rows'],
  detectedIds: TuiAgent[],
  disabledTuiAgents?: TuiAgent[],
  executionHostId = 'local'
): NewTabAgentMenuModel {
  return {
    state: 'settled',
    rows,
    detection: {
      detectedIds,
      isLoading: false,
      isRefreshing: false,
      detectionFailed: false,
      needsServerUpdate: false,
      refresh: async () => detectedIds
    },
    pickerContext: {
      workspace: { kind: 'git-worktree' },
      executionHostId,
      settings: { disabledTuiAgents },
      key: JSON.stringify([executionHostId, detectedIds, disabledTuiAgents])
    }
  }
}

function openPicker() {
  const trigger = document.querySelector<HTMLElement>('[data-agent-launch-picker-trigger]')
  expect(trigger).not.toBeNull()
  fireEvent.pointerDown(trigger!, { button: 0, ctrlKey: false })
}
const renderWithTooltip = (ui: ReactNode) => render(<TooltipProvider>{ui}</TooltipProvider>)
const tabLabels = () => screen.getAllByRole('tab').map((tab) => tab.getAttribute('aria-label'))

describe('AgentLaunchPicker usable harness filtering', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    setLocalRuntimeCapabilitiesForTests([])
    useAppStore.setState(useAppStore.getInitialState(), true)
    useAppStore.setState({
      settings: {
        ...getDefaultSettings('/synthetic'),
        agentDefaultSurface: 'chat',
        nativeChatProviders: {},
        disabledTuiAgents: []
      },
      detectedAgentIds: ['claude', 'codex'],
      isDetectingAgents: false,
      ensureDetectedAgents: async () => ['claude', 'codex']
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    setLocalRuntimeCapabilitiesForTests(null)
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  it('shows only enabled and ready harnesses in the left rail', async () => {
    const model = settledModel(
      [
        { kind: 'chat', agent: 'claude' },
        { kind: 'chat', agent: 'codex' },
        { kind: 'chat', agent: 'antigravity', setup: true },
        { kind: 'chat-unavailable', agent: 'opencode', reason: 'not-installed' }
      ],
      ['claude', 'codex'],
      ['codex']
    )
    renderWithTooltip(<AgentLaunchPicker model={model} agent="claude" onPick={() => {}} />)
    openPicker()
    await waitFor(() => expect(tabLabels()).toEqual(['Claude']))
  })

  it('keeps an ineligible selected agent as a pinned recovery entry until a usable agent is picked and suppresses (CLI) trigger tag', async () => {
    const model = settledModel([{ kind: 'chat', agent: 'claude' }], ['claude', 'codex'], ['codex'])
    function Harness() {
      const [agent, setAgent] = useState<TuiAgent>('codex')
      return (
        <AgentLaunchPicker
          model={model}
          agent={agent}
          cli
          selectAgentOnTab
          onPick={(next) => setAgent(next)}
        />
      )
    }
    renderWithTooltip(<Harness />)
    const trigger = document.querySelector<HTMLElement>('[data-agent-launch-picker-trigger]')
    expect(trigger?.textContent?.trim()).toBe('Codex')
    openPicker()
    await waitFor(() => expect(tabLabels()).toEqual(['Codex', 'Claude']))
    expect(screen.getByText('Codex is disabled in Agent settings.')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: 'Claude' }))
    await waitFor(() => expect(tabLabels()).toEqual(['Claude']))
    expect(trigger?.textContent?.trim()).toBe('Claude (CLI)')
  })

  it('shows recovery copy, Agent settings, and hides recovery rows from search in non-local setupDisabled mode', async () => {
    const model = settledModel(
      [{ kind: 'chat-unavailable', agent: 'claude', reason: 'not-on-host' }],
      [],
      [],
      'runtime:env-1'
    )
    const onOpenSettings = vi.fn()
    renderWithTooltip(
      <AgentLaunchPicker
        model={model}
        agent="claude"
        cli
        setupDisabled
        onOpenAgentSettings={onOpenSettings}
        onPick={() => {}}
      />
    )
    const trigger = document.querySelector<HTMLElement>('[data-agent-launch-picker-trigger]')
    expect(trigger?.textContent?.trim()).toBe('Claude')
    openPicker()
    await waitFor(() =>
      expect(screen.getByText("Claude isn't installed on this host.")).toBeTruthy()
    )
    expect(screen.getByRole('menuitem', { name: 'Agent settings…' })).toBeTruthy()
    const input = screen.getByPlaceholderText('Search agents…')
    fireEvent.change(input, { target: { value: 'claude' } })
    await waitFor(() => expect(screen.getByText('No agents match your search.')).toBeTruthy())
    expect(screen.queryByText("Claude isn't installed on this host.")).toBeNull()
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Agent settings…' }))
    expect(onOpenSettings).toHaveBeenCalledTimes(1)
  })

  it('shows failed-check recovery copy without install links when the selected agent check failed', async () => {
    const model = settledModel(
      [
        { kind: 'chat', agent: 'claude' },
        { kind: 'chat-unavailable', agent: 'codex', reason: 'check-failed' }
      ],
      ['claude'],
      []
    )
    const { unmount } = renderWithTooltip(
      <AgentLaunchPicker
        model={model}
        agent="codex"
        onOpenAgentSettings={() => {}}
        onPick={() => {}}
      />
    )
    openPicker()
    await waitFor(() => expect(tabLabels()).toEqual(['Codex', 'Claude']))
    expect(screen.getByText('Couldn’t check chat availability')).toBeTruthy()
    expect(screen.queryByText(/isn't installed/i)).toBeNull()
    expect(screen.queryByRole('link', { name: /Install Codex/i })).toBeNull()
    expect(screen.getByRole('button', { name: 'Agent settings…' })).toBeTruthy()
    unmount()

    renderWithTooltip(
      <AgentLaunchPicker
        model={model}
        agent="codex"
        setupDisabled
        onOpenAgentSettings={() => {}}
        onPick={() => {}}
      />
    )
    openPicker()
    await waitFor(() => expect(screen.getByText('Couldn’t check chat availability')).toBeTruthy())
    expect(screen.queryByText(/isn't installed/i)).toBeNull()
  })

  it('closes AgentSessionContinuationDialog when opening Agent settings from the empty picker', async () => {
    const worktree = makeWorktree({
      id: `${TEST_REPO.id}::/handoff`,
      repoId: TEST_REPO.id,
      hostId: 'local'
    })
    const openSettingsPage = vi.fn()
    const openSettingsTarget = vi.fn()
    useAppStore.setState({
      repos: [TEST_REPO],
      worktreesByRepo: { [TEST_REPO.id]: [worktree] },
      settings: {
        ...getDefaultSettings('/synthetic'),
        agentDefaultSurface: 'chat',
        nativeChatProviders: {},
        disabledTuiAgents: ['claude']
      },
      ensureDetectedAgents: async () => ['claude'],
      openSettingsPage,
      openSettingsTarget
    })
    useAppStore.setState({ detectedAgentIds: ['claude'] })
    const onOpenChange = vi.fn()
    renderWithTooltip(
      <AgentSessionContinuationDialog
        open
        onOpenChange={onOpenChange}
        request={{
          worktreeId: worktree.id,
          workspacePath: worktree.path,
          launchSource: 'sidebar',
          source: {
            sourceAgent: 'claude',
            sourceTitle: 'Test chat',
            capturedText: 'hello'
          }
        }}
      />
    )
    await waitFor(() =>
      expect(
        document.querySelector<HTMLButtonElement>('[data-agent-launch-picker-trigger]')?.disabled
      ).toBe(false)
    )
    openPicker()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Agent settings…' }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(openSettingsTarget).toHaveBeenCalledWith({ pane: 'agents', repoId: null })
    expect(openSettingsPage).toHaveBeenCalledTimes(1)
  })

  it('renders a concise empty state with Blank Terminal and Agent settings when 0 usable agents exist', async () => {
    const model = settledModel(
      [{ kind: 'chat-unavailable', agent: 'opencode', reason: 'not-installed' }],
      ['claude'],
      ['claude']
    )
    const onOpenSettings = vi.fn()
    renderWithTooltip(
      <AgentLaunchPicker
        model={model}
        agent={null}
        emptyLabel="Blank Terminal"
        onSelectBlankTerminal={() => {}}
        onOpenAgentSettings={onOpenSettings}
        onPick={() => {}}
      />
    )
    openPicker()
    await waitFor(() =>
      expect(document.querySelector('[data-agent-launch-picker-empty="true"]')).not.toBeNull()
    )
    expect(screen.queryAllByRole('tab')).toEqual([])
    expect(screen.getByText('No enabled agents')).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: 'Blank Terminal' })).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Agent settings…' }))
    expect(onOpenSettings).toHaveBeenCalledTimes(1)
  })

  it('scopes remote SSH host detection strictly to the target host without borrowing local detection', async () => {
    const sshRepo = {
      ...TEST_REPO,
      id: 'repo-ssh',
      connectionId: 'ssh-box',
      executionHostId: 'ssh:ssh-box' as const
    }
    const sshWorktree = makeWorktree({
      id: 'repo-ssh::/remote',
      repoId: 'repo-ssh',
      path: '/remote',
      hostId: 'ssh:ssh-box'
    })
    useAppStore.setState({
      repos: [sshRepo],
      worktreesByRepo: { 'repo-ssh': [sshWorktree] },
      detectedAgentIds: ['claude', 'antigravity'],
      remoteDetectedAgentIds: { 'ssh-box': ['codex'] },
      ensureRemoteDetectedAgents: noop,
      refreshRemoteDetectedAgents: noop
    })
    function RemotePicker() {
      const obs = useAgentMenuObservation(
        { workspace: { kind: 'git-worktree', repoId: 'repo-ssh', executionHostId: 'ssh:ssh-box' } },
        true,
        { kind: 'ssh', connectionId: 'ssh-box' }
      )
      return <AgentLaunchPicker model={obs.model} agent="codex" onPick={() => {}} />
    }
    renderWithTooltip(<RemotePicker />)
    await waitFor(() =>
      expect(
        document.querySelector<HTMLButtonElement>('[data-agent-launch-picker-trigger]')?.disabled
      ).toBe(false)
    )
    openPicker()
    await waitFor(() => expect(tabLabels()).toEqual(['Codex']))
    expect(screen.queryByText(/isn't installed|disabled|Couldn’t check/i)).toBeNull()
    expect(screen.queryByRole('link', { name: /Install Codex/i })).toBeNull()
    expect(screen.getByRole('button', { name: 'Open as terminal' }).hasAttribute('disabled')).toBe(
      false
    )
  })

  it('leaves the + tab menu inventory source unchanged (retaining setup and unavailable rows)', async () => {
    const worktree = makeWorktree({ id: `${TEST_REPO.id}::/local`, repoId: TEST_REPO.id })
    useAppStore.setState({
      repos: [TEST_REPO],
      worktreesByRepo: { [TEST_REPO.id]: [worktree] },
      detectedAgentIds: ['claude']
    })
    let observedAgents: TuiAgent[] = []
    function TabMenuProbe() {
      const model = useNewTabAgentMenuRows(worktree.id, true, { kind: 'local' })
      const synthetic: NewTabAgentMenuModel =
        model.state === 'settled'
          ? {
              ...model,
              rows: [
                { kind: 'chat', agent: 'claude' },
                { kind: 'chat', agent: 'antigravity', setup: true },
                { kind: 'chat-unavailable', agent: 'opencode', reason: 'not-installed' }
              ]
            }
          : model
      const entries = useAgentPickerInventoryEntries(
        useAgentLaunchPickerInventorySource(worktree.id, synthetic, false)
      )
      observedAgents = entries.map((e) => e.agent)
      return null
    }
    render(<TabMenuProbe />)
    await waitFor(() => expect(observedAgents).toEqual(['claude', 'opencode', 'antigravity']))
  })
})
