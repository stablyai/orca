// @vitest-environment happy-dom

import { DndContext } from '@dnd-kit/core'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { TooltipProvider } from '@/components/ui/tooltip'
import * as agentMenuLaunchFacts from '@/components/agent/launch-menu/agent-menu-launch-facts'
import * as agentLaunchPickerRows from '../../../../../shared/agent-launch/picker/agent-launch-picker-rows'
import * as stringFingerprint from '../../../../../shared/text/string-fingerprint'
import * as tabBarItemModel from '../model/tab-bar-item-model'
import * as workspaceEditorFiles from '@/store/slices/editor/tabs/workspace-editor-files'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { setLocalRuntimeCapabilitiesForTests } from '@/runtime/hosts/capabilities/local-runtime-capabilities'
import { useAppStore } from '@/store'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { Tab, TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import TabGroupSplitLayout from '../../tab-group/TabGroupSplitLayout'
import TabBar from '../TabBar'

const declineConfirmation = async (): Promise<boolean> => false
const noop = (): void => {}

function seedWorkspace(initialTitle = 'Initial terminal') {
  const worktree = makeWorktree({ id: `${TEST_REPO.id}::/sample`, repoId: TEST_REPO.id })
  const groupId = 'group-1'
  const terminalId = 'term-1'
  const tabId = 'unified-term-1'
  const terminalTab: TerminalTab = {
    id: terminalId,
    worktreeId: worktree.id,
    ptyId: 'pty-1',
    title: initialTitle,
    customTitle: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
  const unifiedTab: Tab = {
    id: tabId,
    entityId: terminalId,
    contentType: 'terminal',
    worktreeId: worktree.id,
    groupId,
    label: initialTitle,
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 1
  }
  const group: TabGroup = {
    id: groupId,
    worktreeId: worktree.id,
    activeTabId: tabId,
    tabOrder: [tabId]
  }
  useAppStore.setState({
    repos: [TEST_REPO],
    worktreesByRepo: { [TEST_REPO.id]: [worktree] },
    settings: {
      ...getDefaultSettings('/synthetic'),
      nativeChatProviders: {}
    },
    activeWorktreeId: worktree.id,
    activeGroupIdByWorktree: { [worktree.id]: groupId },
    groupsByWorktree: { [worktree.id]: [group] },
    tabsByWorktree: { [worktree.id]: [terminalTab] },
    unifiedTabsByWorktree: { [worktree.id]: [unifiedTab] },
    detectedAgentIds: ['claude', 'codex'],
    isDetectingAgents: false,
    ensureDetectedAgents: async () => ['claude', 'codex']
  })
  return { worktree, groupId, terminalId, tabId, terminalTab }
}

function pushTitleBatches(worktreeId: string, terminalId: string, count: number, prefix = 'Batch') {
  for (let i = 1; i <= count; i += 1) {
    const title = `${prefix} ${i}`
    act(() => {
      useAppStore.setState((state) => {
        const nextTabs = (state.tabsByWorktree[worktreeId] ?? []).map((tab) =>
          tab.id === terminalId ? { ...tab, title } : tab
        )
        const nextUnified = (state.unifiedTabsByWorktree[worktreeId] ?? []).map((tab) =>
          tab.entityId === terminalId ? { ...tab, label: title } : tab
        )
        return {
          tabsByWorktree: { ...state.tabsByWorktree, [worktreeId]: nextTabs },
          unifiedTabsByWorktree: { ...state.unifiedTabsByWorktree, [worktreeId]: nextUnified },
          runtimePaneTitlesByTabId: {
            ...state.runtimePaneTitlesByTabId,
            [terminalId]: { 1: title }
          },
          sortEpoch: state.sortEpoch + 1
        }
      })
    })
  }
}

describe('TabBar lazy create-menu and hidden tab-bar isolation', () => {
  let previousApi: typeof window.api | undefined

  beforeEach(() => {
    vi.restoreAllMocks()
    previousApi = window.api
    Object.defineProperty(window, 'api', {
      configurable: true,
      writable: true,
      value: {
        ui: {
          setShortcutRecorderFocused: noop
        }
      }
    })
    setLocalRuntimeCapabilitiesForTests([])
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    Object.defineProperty(window, 'api', {
      configurable: true,
      writable: true,
      value: previousApi
    })
    setLocalRuntimeCapabilitiesForTests(null)
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  it('does zero picker-row work while the + menu is closed across title batches and computes rows on open', async () => {
    const { worktree, groupId, terminalId, terminalTab } = seedWorkspace('Terminal 0')
    const fallbackTabs = [terminalTab]
    const factsSpy = vi.spyOn(agentMenuLaunchFacts, 'readAgentMenuLaunchFacts')
    const rowsSpy = vi.spyOn(agentLaunchPickerRows, 'buildNewTabAgentMenuRows')
    const hashSpy = vi.spyOn(stringFingerprint, 'fingerprintString')

    function Harness() {
      const tabs = useAppStore((s) => s.tabsByWorktree[worktree.id] ?? fallbackTabs)
      return (
        <DndContext>
          <TooltipProvider>
            <TabBar
              tabs={tabs}
              activeTabId={terminalId}
              activeTabType="terminal"
              worktreeId={worktree.id}
              groupId={groupId}
              expandedPaneByTabId={{}}
              showAgentLaunchItems
              onActivate={noop}
              onClose={noop}
              onCloseOthers={noop}
              onCloseToRight={noop}
              onCloseToLeft={noop}
              onNewTerminalTab={noop}
              onNewBrowserTab={noop}
              onSetCustomTitle={noop}
              onSetTabColor={noop}
              onTogglePaneExpand={noop}
            />
          </TooltipProvider>
        </DndContext>
      )
    }

    render(<Harness />)

    pushTitleBatches(worktree.id, terminalId, 20, 'Stream')
    expect(screen.getByText('Stream 20')).toBeTruthy()
    expect(factsSpy).toHaveBeenCalledTimes(0)
    expect(rowsSpy).toHaveBeenCalledTimes(0)
    expect(hashSpy).toHaveBeenCalledTimes(0)

    const trigger = screen.getByRole('button', { name: 'New tab' })
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false })
    fireEvent.click(trigger)

    const menu = await screen.findByRole('menu')
    await waitFor(() => {
      expect(within(menu).getByRole('button', { name: 'New Terminal' })).toBeTruthy()
      expect(within(menu).getByText('Claude')).toBeTruthy()
      expect(within(menu).getByText('Codex')).toBeTruthy()
    })
    expect(rowsSpy.mock.calls.length).toBeGreaterThanOrEqual(1)

    fireEvent.keyDown(menu, { key: 'Escape' })
    await waitFor(() => {
      expect(screen.queryByRole('menu')).toBeNull()
    })

    factsSpy.mockClear()
    rowsSpy.mockClear()
    hashSpy.mockClear()

    pushTitleBatches(worktree.id, terminalId, 20, 'AfterClose')
    expect(screen.getByText('AfterClose 20')).toBeTruthy()
    expect(factsSpy).toHaveBeenCalledTimes(0)
    expect(rowsSpy).toHaveBeenCalledTimes(0)
    expect(hashSpy).toHaveBeenCalledTimes(0)
  })

  it('detaches a hidden TabGroupSplitLayout from title batches and resumes live updates when shown', () => {
    const { worktree, groupId, terminalId, tabId } = seedWorkspace('Hidden initial')
    const editorTabId = 'unified-editor-1'
    const editorFileId = 'editor-file-1'
    useAppStore.setState((state) => ({
      openFiles: [
        {
          id: editorFileId,
          worktreeId: worktree.id,
          filePath: '/sample/notes.md',
          relativePath: 'notes.md',
          language: 'markdown',
          isDirty: false,
          mode: 'edit'
        }
      ],
      unifiedTabsByWorktree: {
        ...state.unifiedTabsByWorktree,
        [worktree.id]: [
          ...(state.unifiedTabsByWorktree[worktree.id] ?? []),
          {
            id: editorTabId,
            entityId: editorFileId,
            contentType: 'editor',
            worktreeId: worktree.id,
            groupId,
            label: 'notes.md',
            customLabel: null,
            color: null,
            sortOrder: 1,
            createdAt: 2
          }
        ]
      },
      groupsByWorktree: {
        ...state.groupsByWorktree,
        [worktree.id]: [
          {
            id: groupId,
            worktreeId: worktree.id,
            activeTabId: tabId,
            tabOrder: [tabId, editorTabId]
          }
        ]
      }
    }))
    const factsSpy = vi.spyOn(agentMenuLaunchFacts, 'readAgentMenuLaunchFacts')
    const rowsSpy = vi.spyOn(agentLaunchPickerRows, 'buildNewTabAgentMenuRows')
    const tabLookupSpy = vi.spyOn(tabBarItemModel, 'createUnifiedTabLookup')
    const editorPlacementSpy = vi.spyOn(workspaceEditorFiles, 'editorTabWorkspace')
    const layout = { type: 'leaf' as const, groupId }

    const rendered = render(
      <ConfirmationDialogContext.Provider value={declineConfirmation}>
        <TooltipProvider>
          <TabGroupSplitLayout
            layout={layout}
            worktreeId={worktree.id}
            focusedGroupId={groupId}
            isWorktreeActive={false}
          />
        </TooltipProvider>
      </ConfirmationDialogContext.Provider>
    )

    expect(screen.getByText('Hidden initial')).toBeTruthy()
    expect(screen.getByText('notes.md')).toBeTruthy()
    tabLookupSpy.mockClear()
    editorPlacementSpy.mockClear()

    pushTitleBatches(worktree.id, terminalId, 25, 'Background')

    // Hidden tab strip remains on its frozen snapshot: zero tab-strip, editor-tab, or picker work.
    expect(screen.getByText('Hidden initial')).toBeTruthy()
    expect(screen.queryByText('Background 25')).toBeNull()
    expect(tabLookupSpy).toHaveBeenCalledTimes(0)
    expect(editorPlacementSpy).toHaveBeenCalledTimes(0)
    expect(factsSpy).toHaveBeenCalledTimes(0)
    expect(rowsSpy).toHaveBeenCalledTimes(0)

    rendered.rerender(
      <ConfirmationDialogContext.Provider value={declineConfirmation}>
        <TooltipProvider>
          <TabGroupSplitLayout
            layout={layout}
            worktreeId={worktree.id}
            focusedGroupId={groupId}
            isWorktreeActive={true}
          />
        </TooltipProvider>
      </ConfirmationDialogContext.Provider>
    )

    expect(screen.getByText('Background 25')).toBeTruthy()
    expect(tabLookupSpy.mock.calls.length).toBeGreaterThanOrEqual(1)
    expect(factsSpy).toHaveBeenCalledTimes(0)
    expect(rowsSpy).toHaveBeenCalledTimes(0)
  })
})
