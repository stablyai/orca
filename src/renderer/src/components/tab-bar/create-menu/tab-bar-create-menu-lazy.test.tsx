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
import { createTabGroupBodyStateSelector } from '../../tab-group/TabGroupPanel'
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
  // Settings first: the default disabled-agent list is a change that drops the inventory seeded below.
  useAppStore.setState({
    settings: {
      ...getDefaultSettings('/synthetic'),
      nativeChatProviders: {}
    }
  })
  useAppStore.setState({
    repos: [TEST_REPO],
    worktreesByRepo: { [TEST_REPO.id]: [worktree] },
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

    // TabBarNewTabMenuContent is lazy-loaded on first open; cold Vitest transform under CI load can exceed 1s.
    const menu = await screen.findByRole('menu', {}, { timeout: 10_000 })
    await waitFor(
      () => {
        expect(within(menu).getByRole('button', { name: 'New Terminal' })).toBeTruthy()
        expect(within(menu).getByText('Claude')).toBeTruthy()
        expect(within(menu).getByText('Codex')).toBeTruthy()
      },
      { timeout: 5_000 }
    )
    expect(rowsSpy.mock.calls.length).toBeGreaterThanOrEqual(1)

    fireEvent.keyDown(menu, { key: 'Escape' })
    await waitFor(
      () => {
        expect(screen.queryByRole('menu')).toBeNull()
      },
      { timeout: 5_000 }
    )

    factsSpy.mockClear()
    rowsSpy.mockClear()
    hashSpy.mockClear()

    pushTitleBatches(worktree.id, terminalId, 20, 'AfterClose')
    expect(screen.getByText('AfterClose 20')).toBeTruthy()
    expect(factsSpy).toHaveBeenCalledTimes(0)
    expect(rowsSpy).toHaveBeenCalledTimes(0)
    expect(hashSpy).toHaveBeenCalledTimes(0)
  })

  it('unmounts a hidden TabGroupSplitLayout tab strip during title batches and mounts live rows when shown', () => {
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

    const renderLayout = (isWorktreeActive: boolean) => (
      <ConfirmationDialogContext.Provider value={declineConfirmation}>
        <TooltipProvider>
          <TabGroupSplitLayout
            layout={layout}
            worktreeId={worktree.id}
            focusedGroupId={groupId}
            isWorktreeActive={isWorktreeActive}
          />
        </TooltipProvider>
      </ConfirmationDialogContext.Provider>
    )

    const rendered = render(renderLayout(false))

    // Hidden panel keeps its body overlay anchor but does not mount the tab strip.
    expect(rendered.container.querySelector('[data-tab-group-body-id]')).not.toBeNull()
    expect(rendered.container.querySelector('[data-tab-group-strip-id]')).toBeNull()
    expect(tabLookupSpy).toHaveBeenCalledTimes(0)
    expect(editorPlacementSpy).toHaveBeenCalledTimes(0)
    expect(factsSpy).toHaveBeenCalledTimes(0)
    expect(rowsSpy).toHaveBeenCalledTimes(0)

    pushTitleBatches(worktree.id, terminalId, 25, 'Background')

    expect(rendered.container.querySelector('[data-tab-group-strip-id]')).toBeNull()
    expect(tabLookupSpy).toHaveBeenCalledTimes(0)
    expect(editorPlacementSpy).toHaveBeenCalledTimes(0)
    expect(factsSpy).toHaveBeenCalledTimes(0)
    expect(rowsSpy).toHaveBeenCalledTimes(0)

    rendered.rerender(renderLayout(true))

    expect(rendered.container.querySelector('[data-tab-group-strip-id]')).not.toBeNull()
    expect(screen.getByText('Background 25')).toBeTruthy()
    expect(screen.getByText('notes.md')).toBeTruthy()
    expect(tabLookupSpy.mock.calls.length).toBeGreaterThanOrEqual(1)
    expect(factsSpy).toHaveBeenCalledTimes(0)
    expect(rowsSpy).toHaveBeenCalledTimes(0)

    // Hiding again unmounts the strip so subsequent background title batches do zero strip work.
    rendered.rerender(renderLayout(false))
    expect(rendered.container.querySelector('[data-tab-group-strip-id]')).toBeNull()
    tabLookupSpy.mockClear()
    editorPlacementSpy.mockClear()
    factsSpy.mockClear()
    rowsSpy.mockClear()

    pushTitleBatches(worktree.id, terminalId, 25, 'ReHidden')
    expect(tabLookupSpy).toHaveBeenCalledTimes(0)
    expect(editorPlacementSpy).toHaveBeenCalledTimes(0)
    expect(factsSpy).toHaveBeenCalledTimes(0)
    expect(rowsSpy).toHaveBeenCalledTimes(0)
  })

  it('re-measures horizontal split resize handle tab-row gaps when a hidden workspace reveals', () => {
    const { worktree, groupId, tabId } = seedWorkspace('Left terminal')
    const rightGroupId = 'group-2'
    const rightTerminalId = 'term-2'
    const rightTabId = 'unified-term-2'
    useAppStore.setState((state) => ({
      tabsByWorktree: {
        ...state.tabsByWorktree,
        [worktree.id]: [
          ...(state.tabsByWorktree[worktree.id] ?? []),
          {
            id: rightTerminalId,
            worktreeId: worktree.id,
            ptyId: 'pty-2',
            title: 'Right terminal',
            customTitle: null,
            color: null,
            sortOrder: 1,
            createdAt: 2
          }
        ]
      },
      unifiedTabsByWorktree: {
        ...state.unifiedTabsByWorktree,
        [worktree.id]: [
          ...(state.unifiedTabsByWorktree[worktree.id] ?? []),
          {
            id: rightTabId,
            entityId: rightTerminalId,
            contentType: 'terminal',
            worktreeId: worktree.id,
            groupId: rightGroupId,
            label: 'Right terminal',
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
          ...(state.groupsByWorktree[worktree.id] ?? []),
          {
            id: rightGroupId,
            worktreeId: worktree.id,
            activeTabId: rightTabId,
            tabOrder: [rightTabId]
          }
        ]
      }
    }))

    const makeRect = (left: number, top: number, width: number, height: number): DOMRect => ({
      x: left,
      y: top,
      left,
      right: left + width,
      top,
      bottom: top + height,
      width,
      height,
      toJSON: () => ({})
    })

    const rectSpy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this.classList.contains('tab-group-split-resize-handle')) {
          return makeRect(500, 0, 1, 600)
        }
        if (this.getAttribute('data-tab-group-strip-id') === rightGroupId) {
          return makeRect(501, 0, 499, 36)
        }
        return makeRect(0, 0, 0, 0)
      })

    const layout = {
      type: 'split' as const,
      direction: 'horizontal' as const,
      ratio: 0.5,
      first: { type: 'leaf' as const, groupId },
      second: { type: 'leaf' as const, groupId: rightGroupId }
    }
    const renderSplit = (isWorktreeActive: boolean) => (
      <ConfirmationDialogContext.Provider value={declineConfirmation}>
        <TooltipProvider>
          <TabGroupSplitLayout
            layout={layout}
            worktreeId={worktree.id}
            focusedGroupId={tabId ? groupId : undefined}
            isWorktreeActive={isWorktreeActive}
          />
        </TooltipProvider>
      </ConfirmationDialogContext.Provider>
    )

    const rendered = render(renderSplit(false))
    expect(
      rendered.container.querySelector(`[data-tab-group-strip-id="${rightGroupId}"]`)
    ).toBeNull()

    rendered.rerender(renderSplit(true))
    expect(
      rendered.container.querySelector(`[data-tab-group-strip-id="${rightGroupId}"]`)
    ).not.toBeNull()
    const grabSegments = Array.from(
      rendered.container.querySelectorAll<HTMLElement>('.tab-group-split-grab')
    )
    expect(grabSegments).toHaveLength(1)
    expect(grabSegments[0].style.top).toBe('37px')
    expect(grabSegments[0].style.height).toBe('563px')
    rectSpy.mockRestore()
  })

  it('skips group and tab array traversal in createTabGroupBodyStateSelector for unchanged workspaces', () => {
    const { worktree, groupId, terminalId, tabId } = seedWorkspace('Unchanged')
    const selector = createTabGroupBodyStateSelector()
    const initialState = useAppStore.getState()
    const groups = initialState.groupsByWorktree[worktree.id]
    const unifiedTabs = initialState.unifiedTabsByWorktree[worktree.id]
    const groupsFindSpy = vi.spyOn(groups, 'find')
    const tabsFindSpy = vi.spyOn(unifiedTabs, 'find')

    const first = selector(initialState, worktree.id, groupId)
    expect(first).toEqual({
      activeTabId: tabId,
      activeTabEntityId: terminalId,
      activeTabContentType: 'terminal',
      activeTabIsStructured: false,
      showsSplitLanding: false
    })
    groupsFindSpy.mockClear()
    tabsFindSpy.mockClear()

    // Unrelated workspace notifications must short-circuit before scanning arrays.
    for (let i = 0; i < 50; i += 1) {
      const nextState = {
        ...initialState,
        sortEpoch: initialState.sortEpoch + i + 1,
        groupsByWorktree: {
          ...initialState.groupsByWorktree,
          'other::/wt': []
        },
        unifiedTabsByWorktree: {
          ...initialState.unifiedTabsByWorktree,
          'other::/wt': []
        }
      }
      expect(selector(nextState, worktree.id, groupId)).toBe(first)
    }
    expect(groupsFindSpy).toHaveBeenCalledTimes(0)
    expect(tabsFindSpy).toHaveBeenCalledTimes(0)

    // Structured agent-session tabs preserve activeTabIsStructured from the full tab record.
    const chatTabId = 'unified-chat-1'
    const chatTab: Tab = {
      id: chatTabId,
      entityId: 'session-1',
      contentType: 'agent-session',
      agentSessionAgent: 'claude',
      worktreeId: worktree.id,
      groupId,
      label: 'Claude',
      customLabel: null,
      color: null,
      sortOrder: 1,
      createdAt: 2
    }
    const structured = selector(
      {
        ...initialState,
        groupsByWorktree: {
          ...initialState.groupsByWorktree,
          [worktree.id]: [{ ...groups[0], activeTabId: chatTabId, tabOrder: [tabId, chatTabId] }]
        },
        unifiedTabsByWorktree: {
          ...initialState.unifiedTabsByWorktree,
          [worktree.id]: [...unifiedTabs, chatTab]
        }
      },
      worktree.id,
      groupId
    )
    expect(structured).toEqual({
      activeTabId: chatTabId,
      activeTabEntityId: 'session-1',
      activeTabContentType: 'agent-session',
      activeTabIsStructured: true,
      showsSplitLanding: false
    })

    // Structural changes in the watched workspace still recompute immediately.
    const nextGroups = [{ ...groups[0], activeTabId: null, tabOrder: [] }]
    const emptied = selector(
      {
        ...initialState,
        groupsByWorktree: { ...initialState.groupsByWorktree, [worktree.id]: nextGroups },
        splitLandingGroupIds: { [groupId]: worktree.id }
      },
      worktree.id,
      groupId
    )
    expect(emptied).toEqual({
      activeTabId: null,
      activeTabEntityId: null,
      activeTabContentType: null,
      activeTabIsStructured: false,
      showsSplitLanding: true
    })
  })
})
