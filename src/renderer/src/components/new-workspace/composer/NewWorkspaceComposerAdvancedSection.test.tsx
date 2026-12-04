// @vitest-environment happy-dom

import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store/index'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { SparsePreset } from '../../../../../shared/worktree/create-types'
import type { SetupConfig } from '../../../../../shared/workspace-setup/hooks/orca-hook-setup-config'
import { NewWorkspaceComposerAgentSection } from './NewWorkspaceComposerAgentSection'
import { NewWorkspaceComposerAdvancedSection } from './NewWorkspaceComposerAdvancedSection'
import { ComposerParentWorktreePicker } from '../branch-selection/ComposerParentWorktreePicker'
import SparseCheckoutPresetSelect from '@/components/sparse/SparseCheckoutPresetSelect'

const SAMPLE_REPO: Repo = {
  id: 'repo-1',
  path: '/src/orca',
  displayName: 'orca',
  badgeColor: 'var(--muted-foreground)',
  addedAt: 0
}

const SAMPLE_SETUP_CONFIG: SetupConfig = {
  kind: 'setup',
  source: 'yaml',
  command: 'pnpm install --frozen-lockfile\npnpm build:shared'
}

function makeWorktree(index: number): Worktree {
  const name = `worktree-item-${String(index).padStart(2, '0')}`
  return {
    id: `repo-1::/src/${name}`,
    instanceId: `inst-${index}`,
    repoId: SAMPLE_REPO.id,
    hostId: 'local',
    path: `/src/${name}`,
    branch: `refs/heads/feat/${name}`,
    head: 'abc123',
    isBare: false,
    isMainWorktree: false,
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    comment: '',
    isUnread: false,
    isPinned: false,
    displayName: name,
    sortOrder: index,
    lastActivityAt: 0
  }
}

function makeSparsePreset(index: number): SparsePreset {
  const name = `preset-item-${String(index).padStart(2, '0')}`
  return {
    id: `preset-${index}`,
    repoId: SAMPLE_REPO.id,
    name,
    directories: [`packages/pkg-${index}`, `apps/app-${index}`],
    createdAt: 0,
    updatedAt: 0
  }
}

function renderAdvancedSection(
  overrides: Partial<React.ComponentProps<typeof NewWorkspaceComposerAdvancedSection>> = {}
) {
  const props: React.ComponentProps<typeof NewWorkspaceComposerAdvancedSection> = {
    advancedOpen: true,
    setupChoiceRevealRequest: 0,
    onSetupChoiceRevealed: vi.fn(),
    sparseEditing: false,
    onSparseEditingChange: vi.fn(),
    smartNameSelection: null,
    name: '',
    onNameValueChange: vi.fn(),
    selectedRepoIsGit: true,
    branchesEnabled: true,
    canReuseSelectedBranch: false,
    branchNameInputId: 'test-branch-input',
    branchNameOverride: '',
    onBranchNameOverrideChange: vi.fn(),
    parentWorktreeId: null,
    onParentWorktreeIdChange: vi.fn(),
    selectedRepoExecutionHostId: 'local',
    selectedRepoProjectId: SAMPLE_REPO.id,
    activeFolderWorkspaceId: null,
    note: '',
    onNoteChange: vi.fn(),
    setupControlsEnabled: true,
    setupConfig: SAMPLE_SETUP_CONFIG,
    requiresExplicitSetupChoice: false,
    resolvedSetupDecision: 'skip',
    onSetupDecisionChange: vi.fn(),
    showSetupAgentStartupPolicy: true,
    setupAgentStartupPolicy: 'start-immediately',
    onSetupAgentStartupPolicyChange: vi.fn(),
    setupDecision: 'skip',
    shouldWaitForSetupCheck: false,
    sparseControlsEnabled: true,
    repoId: SAMPLE_REPO.id,
    sparsePresets: [],
    sparseSelectedPresetId: null,
    onSparseSelectPreset: vi.fn(),
    canUseSparseCheckout: true,
    ...overrides
  }
  return {
    props,
    ...render(
      <TooltipProvider>
        <NewWorkspaceComposerAdvancedSection {...props} />
      </TooltipProvider>
    )
  }
}

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class MockResizeObserver implements ResizeObserver {
      private callback: ResizeObserverCallback
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback
      }
      observe(target: Element): void {
        const height = target.getAttribute('data-slot') === 'command-list' ? 224 : 36
        const entry: ResizeObserverEntry = {
          target,
          contentRect: new DOMRect(0, 0, 260, height),
          borderBoxSize: [{ blockSize: height, inlineSize: 260 }],
          contentBoxSize: [{ blockSize: height, inlineSize: 260 }],
          devicePixelContentBoxSize: [{ blockSize: height, inlineSize: 260 }]
        }
        this.callback([entry], this)
      }
      unobserve(): void {}
      disconnect(): void {}
    }
  )
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    if (this.getAttribute('data-slot') === 'command-list') {
      return new DOMRect(0, 0, 260, 224)
    }
    return new DOMRect(0, 0, 260, 36)
  })
  useAppStore.setState({
    repos: [SAMPLE_REPO],
    worktreesByRepo: { [SAMPLE_REPO.id]: [] },
    worktreeLineageById: {},
    workspaceLineageByChildKey: {},
    sparsePresetsByRepo: { [SAMPLE_REPO.id]: [] },
    sparsePresetsLoadStatusByRepo: { [SAMPLE_REPO.id]: 'loaded' },
    sparsePresetsErrorByRepo: {}
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Advanced trigger & collapsed Failed indicator', () => {
  it('shows a red Failed indicator beside the collapsed Advanced trigger and hides it when expanded', () => {
    const baseProps = {
      quickAgent: null,
      onQuickAgentChange: vi.fn(),
      onOpenAgentSettings: vi.fn(),
      createDisabled: false,
      onCreate: vi.fn(),
      advancedOpen: false,
      onToggleAdvanced: vi.fn(),
      visibleQuickAgents: [],
      defaultTuiAgent: null,
      handleSetDefaultAgent: vi.fn(),
      setupFailed: true
    }

    const { rerender } = render(
      <TooltipProvider>
        <NewWorkspaceComposerAgentSection {...baseProps} />
      </TooltipProvider>
    )

    const trigger = screen.getByRole('button', { name: /Advanced/i })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    // Chevron must follow the text, never precede it.
    expect(trigger.firstChild?.textContent?.trim()).toBe('Advanced')
    expect(screen.getByText('Failed')).toBeTruthy()
    expect(screen.getByTestId('advanced-collapsed-failed-dot')).toBeTruthy()

    rerender(
      <TooltipProvider>
        <NewWorkspaceComposerAgentSection {...baseProps} advancedOpen />
      </TooltipProvider>
    )
    expect(screen.queryByTestId('advanced-collapsed-failed-dot')).toBeNull()
  })
})

describe('Run setup row, Wait before agent, and Show details drawer', () => {
  it('shows "Run setup" label and renders "Wait before agent" only when Run setup is ON', () => {
    const onPolicyChange = vi.fn()
    const { rerender, props } = renderAdvancedSection({
      resolvedSetupDecision: 'skip',
      setupDecision: 'skip',
      onSetupAgentStartupPolicyChange: onPolicyChange
    })

    expect(screen.getByText('Run setup')).toBeTruthy()
    expect(screen.queryByText('Run setup command')).toBeNull()
    expect(screen.queryByText('Wait before agent')).toBeNull()
    expect(screen.queryByText(/Wait for setup to complete/i)).toBeNull()

    rerender(
      <TooltipProvider>
        <NewWorkspaceComposerAdvancedSection
          {...props}
          resolvedSetupDecision="run"
          setupDecision="run"
          onSetupAgentStartupPolicyChange={onPolicyChange}
        />
      </TooltipProvider>
    )

    expect(screen.getByText('Wait before agent')).toBeTruthy()
    const waitSwitch = screen.getByRole('switch', { name: 'Wait before agent' })
    fireEvent.click(waitSwitch)
    expect(onPolicyChange).toHaveBeenCalledWith('wait-for-setup')
  })

  it('toggles Show details drawer, omits repeated orca.yaml, and shows Exit code + error output only on failure', () => {
    const { rerender, props } = renderAdvancedSection({
      resolvedSetupDecision: 'run',
      setupDecision: 'run'
    })

    expect(screen.queryByText(/pnpm install --frozen-lockfile/)).toBeNull()
    const detailsBtn = screen.getByRole('button', { name: /Show details/i })
    expect(detailsBtn.getAttribute('aria-expanded')).toBe('false')

    fireEvent.click(detailsBtn)
    expect(detailsBtn.getAttribute('aria-expanded')).toBe('true')
    const drawer = screen.getByTestId('setup-details-drawer')
    expect(within(drawer).getByText(/pnpm install --frozen-lockfile/)).toBeTruthy()
    expect(within(drawer).queryByText('orca.yaml')).toBeNull()
    expect(within(drawer).queryByText(/Exit code/i)).toBeNull()

    // With failure data, show red Failed indicator on row plus Exit code and error output in drawer.
    rerender(
      <TooltipProvider>
        <NewWorkspaceComposerAdvancedSection
          {...props}
          resolvedSetupDecision="run"
          setupDecision="run"
          setupFailure={{ exitCode: 1, errorOutput: 'ERR_PNPM_FETCH_404 GET registry failed' }}
        />
      </TooltipProvider>
    )

    expect(screen.getByText('Failed')).toBeTruthy()
    const failedDrawer = screen.getByTestId('setup-details-drawer')
    expect(within(failedDrawer).getByText('Exit code 1')).toBeTruthy()
    expect(within(failedDrawer).getByText(/ERR_PNPM_FETCH_404/)).toBeTruthy()
    expect(within(failedDrawer).queryByText('orca.yaml')).toBeNull()
  })
})

describe('Branch row and More options disclosure', () => {
  it('uses "Branch" with "Auto" placeholder and reveals Nest under, Note, and Checkout behind More options', async () => {
    renderAdvancedSection()

    const branchInput = screen.getByLabelText('Branch')
    expect(branchInput.getAttribute('placeholder')).toBe('Auto')

    // More options collapsed by default
    expect(screen.queryByText('Nest under')).toBeNull()
    expect(screen.queryByLabelText('Note')).toBeNull()
    expect(screen.queryByText('Checkout')).toBeNull()

    const moreBtn = screen.getByRole('button', { name: /More options/i })
    expect(moreBtn.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(moreBtn)

    expect(screen.getByRole('button', { name: /Fewer options/i })).toBeTruthy()
    expect(screen.getByText('Nest under')).toBeTruthy()
    expect(screen.getByLabelText('Note').getAttribute('placeholder')).toBe('Add note')
    expect(screen.getByText('Checkout')).toBeTruthy()

    // Never "No parent" and no helper paragraphs
    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: 'Nest under' })).toBeTruthy()
    })
    expect(screen.queryByText('No parent')).toBeNull()
    expect(screen.queryByText(/Nests this workspace/i)).toBeNull()
    expect(screen.queryByText(/Only available for local Git/i)).toBeNull()
  })
})

describe('Nest under picker (ComposerParentWorktreePicker)', () => {
  it('supports ARIA attributes, keyboard ArrowDown/ArrowUp/Enter selection, and Escape focus return', async () => {
    const items = [makeWorktree(1), makeWorktree(2), makeWorktree(3)]
    useAppStore.setState({
      repos: [SAMPLE_REPO],
      worktreesByRepo: { [SAMPLE_REPO.id]: items }
    })
    const onChange = vi.fn()

    render(
      <TooltipProvider>
        <ComposerParentWorktreePicker
          repoId={SAMPLE_REPO.id}
          executionHostId="local"
          value={null}
          onChange={onChange}
          compact
        />
      </TooltipProvider>
    )

    const trigger = screen.getByRole('combobox', { name: /Nest under/i })
    expect(trigger.getAttribute('aria-haspopup')).toBe('listbox')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.textContent).toContain('None')
    expect(trigger.textContent).not.toContain('No parent')

    fireEvent.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')

    const listbox = await screen.findByRole('listbox')
    expect(listbox).toBeTruthy()
    const searchInput = screen.getByPlaceholderText(/Search workspaces/i)

    // Press Escape -> closes and returns focus to trigger
    fireEvent.keyDown(searchInput, { key: 'Escape' })
    await waitFor(() => {
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
    })
    expect(document.activeElement).toBe(trigger)

    // Reopen and navigate with ArrowDown, ArrowDown, ArrowUp -> selects item 1
    fireEvent.click(trigger)
    const searchInput2 = await screen.findByPlaceholderText(/Search workspaces/i)
    fireEvent.keyDown(searchInput2, { key: 'ArrowDown' })
    fireEvent.keyDown(searchInput2, { key: 'ArrowDown' })
    fireEvent.keyDown(searchInput2, { key: 'ArrowUp' })
    fireEvent.keyDown(searchInput2, { key: 'Enter' })

    expect(onChange).toHaveBeenCalledWith(items[0].id)
  })

  it.each([0, 1, 5, 32])('handles %i workspaces and reaches the last item', async (count) => {
    const items = Array.from({ length: count }, (_, idx) => makeWorktree(idx + 1))
    useAppStore.setState({
      repos: [SAMPLE_REPO],
      worktreesByRepo: { [SAMPLE_REPO.id]: items }
    })
    const onChange = vi.fn()

    render(
      <TooltipProvider>
        <ComposerParentWorktreePicker
          repoId={SAMPLE_REPO.id}
          executionHostId="local"
          value={null}
          onChange={onChange}
          compact
        />
      </TooltipProvider>
    )

    const trigger = screen.getByRole('combobox', { name: /Nest under/i })
    fireEvent.click(trigger)
    const searchInput = await screen.findByPlaceholderText(/Search workspaces/i)

    // Verify "None" option has role="option" and aria-selected="true"
    const noneOption = screen.getByRole('option', { name: 'None' })
    expect(noneOption.getAttribute('aria-selected')).toBe('true')

    if (count > 0) {
      // Navigate all the way to the last item using End or ArrowDown
      for (let i = 0; i < count; i++) {
        fireEvent.keyDown(searchInput, { key: 'ArrowDown' })
      }
      fireEvent.keyDown(searchInput, { key: 'Enter' })
      expect(onChange).toHaveBeenCalledWith(items[count - 1].id)
    } else {
      fireEvent.keyDown(searchInput, { key: 'Enter' })
      expect(onChange).toHaveBeenCalledWith(null)
    }
  })
})

describe('Checkout picker (SparseCheckoutPresetSelect)', () => {
  it('supports ARIA attributes, "Full" default, keyboard selection, and Escape focus return', async () => {
    const presets = [makeSparsePreset(1), makeSparsePreset(2), makeSparsePreset(3)]
    useAppStore.setState({
      repos: [SAMPLE_REPO],
      sparsePresetsByRepo: { [SAMPLE_REPO.id]: presets },
      sparsePresetsLoadStatusByRepo: { [SAMPLE_REPO.id]: 'loaded' }
    })
    const onSelectPreset = vi.fn()

    render(
      <TooltipProvider>
        <SparseCheckoutPresetSelect
          repoId={SAMPLE_REPO.id}
          presets={presets}
          selectedPresetId={null}
          onSelectPreset={onSelectPreset}
          compact
        />
      </TooltipProvider>
    )

    const trigger = screen.getByRole('combobox', { name: /Checkout/i })
    expect(trigger.getAttribute('aria-haspopup')).toBe('listbox')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.textContent).toContain('Full')

    fireEvent.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    const listbox = await screen.findByRole('listbox')
    expect(listbox).toBeTruthy()
    const options = within(listbox).getAllByRole('option')
    expect(options[0].getAttribute('aria-selected')).toBe('true')

    const searchInput = screen.getByPlaceholderText(/Find a preset/i)
    fireEvent.keyDown(searchInput, { key: 'Escape' })
    await waitFor(() => {
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
    })
    expect(document.activeElement).toBe(trigger)

    // Reopen and select preset 2 via keyboard
    fireEvent.click(trigger)
    const searchInput2 = await screen.findByPlaceholderText(/Find a preset/i)
    fireEvent.keyDown(searchInput2, { key: 'ArrowDown' })
    fireEvent.keyDown(searchInput2, { key: 'ArrowDown' })
    fireEvent.keyDown(searchInput2, { key: 'Enter' })
    expect(onSelectPreset).toHaveBeenCalledWith(presets[1])
  })

  it.each([0, 1, 5, 32])('handles %i presets and reaches the last item', async (count) => {
    const presets = Array.from({ length: count }, (_, idx) => makeSparsePreset(idx + 1))
    useAppStore.setState({
      repos: [SAMPLE_REPO],
      sparsePresetsByRepo: { [SAMPLE_REPO.id]: presets },
      sparsePresetsLoadStatusByRepo: { [SAMPLE_REPO.id]: 'loaded' }
    })
    const onSelectPreset = vi.fn()

    render(
      <TooltipProvider>
        <SparseCheckoutPresetSelect
          repoId={SAMPLE_REPO.id}
          presets={presets}
          selectedPresetId={null}
          onSelectPreset={onSelectPreset}
          compact
        />
      </TooltipProvider>
    )

    const trigger = screen.getByRole('combobox', { name: /Checkout/i })
    fireEvent.click(trigger)
    const listbox = await screen.findByRole('listbox')
    const options = within(listbox).getAllByRole('option')
    expect(options).toHaveLength(count + 1)

    if (count > 0) {
      fireEvent.click(options[count])
      expect(onSelectPreset).toHaveBeenCalledWith(presets[count - 1])
    } else {
      fireEvent.click(options[0])
      expect(onSelectPreset).toHaveBeenCalledWith(null)
    }
  })
})
