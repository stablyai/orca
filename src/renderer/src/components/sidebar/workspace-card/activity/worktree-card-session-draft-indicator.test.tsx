// @vitest-environment happy-dom

import { act, cleanup, render, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  addNativeChatPendingAttachment,
  clearNativeChatPendingAttachments,
  dropNativeChatPendingAttachmentsWhere
} from '@/components/native-chat/attachments/chips/native-chat-pending-attachment-cache'
import { hydrateNativeChatComposerDrafts } from '@/components/native-chat/drafts/native-chat-composer-draft-load'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from '@/components/native-chat/drafts/native-chat-composer-draft-storage'
import {
  clearNativeChatComposerDraftIfUnchanged,
  updateNativeChatComposerDraft
} from '@/components/native-chat/drafts/native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from '@/components/native-chat/drafts/native-chat-draft-reset'
import { structuredAgentSessionDraftScopeKey } from '@/components/native-chat/drafts/native-chat-draft-scope'
import { useAppStore } from '@/store'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { registerRuntimeTerminalTab } from '@/runtime/hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'
import {
  captureParkedTerminalPaneCandidates,
  retireParkedTerminalTab
} from '@/components/terminal-pane/parking/output-watchers/terminal-parked-watcher-registry'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import WorktreeCardAgents from './WorktreeCardAgents'
import {
  clearWorktreeAgentExpansionStateForTests,
  seedWorktreeAgentExpansionStateForTests
} from './worktree-card-agents-expansion-state'

const WORKTREE_ID = 'repo-1::/sample'
const SESSION_A = '11111111-1111-4111-8111-111111111111'
const SESSION_B = '22222222-2222-4222-8222-222222222222'
const PANE_A = chatPaneKey(SESSION_A)
const PANE_B = chatPaneKey(SESSION_B)
const SCOPE_A = structuredAgentSessionDraftScopeKey(SESSION_A)

afterEach(() => {
  cleanup()
  clearNativeChatComposerDraftsForTests()
  dropNativeChatPendingAttachmentsWhere(() => true)
  clearWorktreeAgentExpansionStateForTests()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function stubPaneManager(getLeafId: (id: number) => string | null): PaneManager {
  const fixture = { getLeafId }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Registered terminal tab tests only invoke getLeafId on the stub manager.
  return fixture as unknown as PaneManager
}

function makeChatTab(id: string, entityId: string, label: string, sortOrder: number): Tab {
  return {
    id,
    entityId,
    contentType: 'agent-session',
    agentSessionAgent: 'codex',
    worktreeId: WORKTREE_ID,
    groupId: 'group-1',
    executionHostId: 'local',
    label,
    customLabel: null,
    color: null,
    sortOrder,
    createdAt: 1
  }
}

function makeStatusEntry(
  paneKey: string,
  overrides: Partial<AgentStatusEntry> = {}
): AgentStatusEntry {
  return {
    paneKey,
    worktreeId: WORKTREE_ID,
    agentType: 'codex',
    state: 'done',
    prompt: 'Session task',
    updatedAt: 100,
    stateStartedAt: 100,
    stateHistory: [],
    ...overrides
  }
}

function renderTwoSessions(
  mode: 'compact' | 'full',
  entryAOverrides: Partial<AgentStatusEntry> = {},
  entryBOverrides: Partial<AgentStatusEntry> = {}
) {
  const worktree = makeWorktree({ id: WORKTREE_ID, repoId: 'repo-1' })
  const tabA = makeChatTab('tab-a', SESSION_A, 'Session A', 0)
  const tabB = makeChatTab('tab-b', SESSION_B, 'Session B', 1)
  seedWorktreeAgentExpansionStateForTests(worktree.id, {
    expandedLineageParents: new Set([PANE_A, PANE_B]),
    expandedIdleChildGroups: new Set(),
    compactRootListExpanded: true
  })
  useAppStore.setState({
    activeWorktreeId: worktree.id,
    activeTabType: 'agent-session',
    activeTabIdByWorktree: { [worktree.id]: tabA.id },
    worktreesByRepo: { 'repo-1': [worktree] },
    agentActivityDisplayMode: mode,
    unifiedTabsByWorktree: { [worktree.id]: [tabA, tabB] },
    agentStatusByPaneKey: acceptedAgentStatuses([
      [PANE_A, makeStatusEntry(PANE_A, { prompt: 'Auth refactor', ...entryAOverrides })],
      [PANE_B, makeStatusEntry(PANE_B, { prompt: 'Docs cleanup', ...entryBOverrides })]
    ]),
    acknowledgedAgentsByPaneKey: { [PANE_A]: 1000, [PANE_B]: 1000 }
  })
  const view = render(
    <TooltipProvider>
      <WorktreeCardAgents worktreeId={worktree.id} executionHostId="local" />
    </TooltipProvider>
  )
  const getRows = () =>
    Array.from(view.container.querySelectorAll<HTMLElement>('[data-workspace-agent-row]'))
  return { ...view, getRows, tabA, tabB, worktree }
}

describe('WorktreeCardAgents session draft indicator', () => {
  it.each(['compact', 'full'] as const)(
    'shows Draft only on session A in %s mode when A has a draft and switching to B, then hides on whitespace or send clear',
    (mode) => {
      const { getRows, tabB, worktree } = renderTwoSessions(mode)
      expect(getRows()).toHaveLength(2)
      expect(getRows()[0].querySelector('[data-session-draft-indicator]')).toBeNull()
      expect(getRows()[1].querySelector('[data-session-draft-indicator]')).toBeNull()

      act(() => {
        updateNativeChatComposerDraft(SCOPE_A, { text: 'Review auth middleware' }, 'immediate')
        useAppStore.setState({
          activeTabIdByWorktree: { [worktree.id]: tabB.id }
        })
      })

      const [rowA, rowB] = getRows()
      const indicatorA = rowA.querySelector('[data-session-draft-indicator]')
      expect(indicatorA?.textContent).toBe('Draft')
      expect(rowB.querySelector('[data-session-draft-indicator]')).toBeNull()

      act(() => {
        updateNativeChatComposerDraft(SCOPE_A, { text: '   \n\t' }, 'immediate')
      })
      expect(getRows()[0].querySelector('[data-session-draft-indicator]')).toBeNull()

      act(() => {
        updateNativeChatComposerDraft(SCOPE_A, { text: 'Follow up prompt' }, 'immediate')
      })
      expect(getRows()[0].querySelector('[data-session-draft-indicator]')?.textContent).toBe(
        'Draft'
      )

      act(() => {
        clearNativeChatComposerDraftIfUnchanged(SCOPE_A, { text: 'Follow up prompt', images: [] })
      })
      expect(getRows()[0].querySelector('[data-session-draft-indicator]')).toBeNull()
    }
  )

  it.each(['compact', 'full'] as const)(
    'coexists with working and unread states in %s mode without overwriting them',
    (mode) => {
      const freshAt = Date.now()
      const { getRows } = renderTwoSessions(
        mode,
        {
          state: 'working',
          toolName: 'Read',
          toolInput: 'src/app.ts',
          updatedAt: freshAt,
          stateStartedAt: freshAt
        },
        { state: 'done', updatedAt: freshAt + 1000, stateStartedAt: freshAt + 1000 }
      )
      act(() => {
        updateNativeChatComposerDraft(SCOPE_A, { text: 'Next step' }, 'immediate')
        updateNativeChatComposerDraft(
          structuredAgentSessionDraftScopeKey(SESSION_B),
          { text: 'Reply later' },
          'immediate'
        )
      })

      const [rowA, rowB] = getRows()
      expect(rowA.querySelector('[data-session-draft-indicator]')?.textContent).toBe('Draft')
      expect(within(rowA).getAllByLabelText('Working').length).toBeGreaterThan(0)
      expect(rowB.querySelector('[data-session-draft-indicator]')?.textContent).toBe('Draft')
      expect(within(rowB).getAllByLabelText(/Unread/).length).toBeGreaterThan(0)
      expect(within(rowB).getByText('Session B').className).toContain('font-semibold')
    }
  )

  it('shows Draft for image-only drafts and pending uploads, and clears when removed', () => {
    const { getRows } = renderTwoSessions('compact')

    act(() => {
      updateNativeChatComposerDraft(
        SCOPE_A,
        { text: '', images: [{ id: 'img-1', path: '/tmp/shot.png' }] },
        'immediate'
      )
    })
    expect(getRows()[0].querySelector('[data-session-draft-indicator]')?.textContent).toBe('Draft')

    act(() => {
      updateNativeChatComposerDraft(SCOPE_A, { text: '', images: [] }, 'immediate')
    })
    expect(getRows()[0].querySelector('[data-session-draft-indicator]')).toBeNull()

    act(() => {
      addNativeChatPendingAttachment(SCOPE_A, {
        id: 'pending-1',
        path: '',
        previewUrl: 'data:image/png;base64,AA==',
        pending: true,
        pendingName: 'upload.png'
      })
    })
    expect(getRows()[0].querySelector('[data-session-draft-indicator]')?.textContent).toBe('Draft')

    act(() => {
      clearNativeChatPendingAttachments(SCOPE_A)
    })
    expect(getRows()[0].querySelector('[data-session-draft-indicator]')).toBeNull()
  })

  it('does not show Draft on subagent rows, supports PTY pane keys, and shows hydrated drafts', async () => {
    const worktree = makeWorktree({ id: WORKTREE_ID, repoId: 'repo-1' })
    const tabA = makeChatTab('tab-a', SESSION_A, 'Session A', 0)
    const ptyLeaf = '33333333-3333-4333-8333-333333333333'
    const ptyPaneKey = makePaneKey('pty-tab-1', ptyLeaf)
    const legacyLeaf = '44444444-4444-4444-8444-444444444444'
    const legacyPaneKey = 'pty-tab-legacy:1'
    const legacyDraftScope = makePaneKey('pty-tab-legacy', legacyLeaf)
    const ptyTab: TerminalTab = {
      id: 'pty-tab-1',
      ptyId: 'pty-1',
      worktreeId: WORKTREE_ID,
      title: 'Codex',
      customTitle: null,
      color: null,
      sortOrder: 1,
      createdAt: 2
    }
    const legacyPtyTab: TerminalTab = {
      id: 'pty-tab-legacy',
      ptyId: 'pty-legacy',
      worktreeId: WORKTREE_ID,
      title: 'Codex',
      customTitle: null,
      color: null,
      sortOrder: 2,
      createdAt: 3
    }
    const subagentPaneKey = `${PANE_A}\u0000subagent:child-1`

    const storage = createMemoryNativeChatComposerDraftStorage()
    storage.drafts.set(SCOPE_A, {
      text: 'Restored after restart',
      images: [],
      savedAt: 50
    })
    setNativeChatComposerDraftStorageForTests(storage)

    seedWorktreeAgentExpansionStateForTests(worktree.id, {
      expandedLineageParents: new Set([PANE_A]),
      expandedIdleChildGroups: new Set(),
      compactRootListExpanded: true
    })
    useAppStore.setState({
      worktreesByRepo: { 'repo-1': [worktree] },
      agentActivityDisplayMode: 'compact',
      tabsByWorktree: { [WORKTREE_ID]: [ptyTab, legacyPtyTab] },
      terminalLayoutsByTabId: {
        'pty-tab-legacy': {
          root: { type: 'leaf', leafId: legacyLeaf },
          activeLeafId: legacyLeaf,
          expandedLeafId: null
        }
      },
      unifiedTabsByWorktree: { [WORKTREE_ID]: [tabA] },
      agentStatusByPaneKey: acceptedAgentStatuses([
        [
          PANE_A,
          makeStatusEntry(PANE_A, {
            prompt: 'Parent chat',
            children: [
              {
                id: 'child-1',
                providerId: 'task-child-1',
                kind: 'agent',
                name: 'Worker child',
                agentType: 'general-purpose',
                state: 'working',
                membership: 'live',
                firstObservedAt: 100,
                observedAt: 100,
                stoppable: false,
                invocation: { invocationId: 'inv-1', generation: 1 }
              }
            ]
          })
        ],
        [ptyPaneKey, makeStatusEntry(ptyPaneKey, { tabId: 'pty-tab-1', prompt: 'PTY chat' })],
        [
          legacyPaneKey,
          makeStatusEntry(legacyPaneKey, { tabId: 'pty-tab-legacy', prompt: 'Legacy PTY chat' })
        ]
      ])
    })

    const unregisterLegacy = registerRuntimeTerminalTab({
      tabId: 'pty-tab-legacy',
      worktreeId: worktree.id,
      getManager: () => stubPaneManager((id) => (id === 1 ? legacyLeaf : null)),
      getContainer: () => null,
      getPtyIdForPane: () => null,
      getTabWideAgentHintLeafId: () => null
    })

    try {
      const { container } = render(
        <TooltipProvider>
          <WorktreeCardAgents worktreeId={WORKTREE_ID} executionHostId="local" />
        </TooltipProvider>
      )

      await act(async () => {
        await hydrateNativeChatComposerDrafts()
        updateNativeChatComposerDraft(ptyPaneKey, { text: 'PTY unsent' }, 'immediate')
        updateNativeChatComposerDraft(legacyDraftScope, { text: 'Legacy PTY unsent' }, 'immediate')
        updateNativeChatComposerDraft(
          subagentPaneKey,
          { text: 'Ignored subagent draft' },
          'immediate'
        )
      })

      const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-workspace-agent-row]'))
      expect(rows).toHaveLength(4)
      const parentRow = rows.find((row) => row.textContent?.includes('Session A'))
      const childRow = rows.find((row) => row.textContent?.includes('Worker child'))
      const ptyRow = rows.find((row) => row.textContent?.includes('PTY chat'))
      const legacyRow = rows.find((row) => row.textContent?.includes('Legacy PTY chat'))
      expect(parentRow).toBeTruthy()
      expect(childRow).toBeTruthy()
      expect(ptyRow).toBeTruthy()
      expect(legacyRow).toBeTruthy()

      expect(parentRow!.querySelector('[data-session-draft-indicator]')?.textContent).toBe('Draft')
      expect(ptyRow!.querySelector('[data-session-draft-indicator]')?.textContent).toBe('Draft')
      // Unopenable legacy numeric status rows fail closed even if a mounted PaneManager maps slot 1.
      expect(legacyRow!.querySelector('[data-session-draft-indicator]')).toBeNull()
      expect(childRow!.querySelector('[data-session-draft-indicator]')).toBeNull()
    } finally {
      unregisterLegacy()
    }
  })

  it('shows Draft for unmounted single-leaf title-derived rows', () => {
    const worktree = makeWorktree({ id: WORKTREE_ID, repoId: 'repo-1' })
    const leaf1 = '55555555-5555-4555-8555-555555555551'
    const tabId = 'pty-tab-title-single'
    const tab: TerminalTab = {
      id: tabId,
      ptyId: 'pty-1',
      worktreeId: WORKTREE_ID,
      title: '✳ Claude Code',
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    }

    seedWorktreeAgentExpansionStateForTests(worktree.id, {
      expandedLineageParents: new Set(),
      expandedIdleChildGroups: new Set(),
      compactRootListExpanded: true
    })

    useAppStore.setState({
      worktreesByRepo: { 'repo-1': [worktree] },
      agentActivityDisplayMode: 'compact',
      tabsByWorktree: { [WORKTREE_ID]: [tab] },
      ptyIdsByTabId: { [tabId]: ['pty-1'] },
      runtimePaneTitlesByTabId: { [tabId]: { 1: '✳ Claude Code' } },
      terminalLayoutsByTabId: {
        [tabId]: {
          root: { type: 'leaf', leafId: leaf1 },
          activeLeafId: leaf1,
          expandedLeafId: null
        }
      }
    })

    const { container } = render(
      <TooltipProvider>
        <WorktreeCardAgents worktreeId={WORKTREE_ID} executionHostId="local" />
      </TooltipProvider>
    )

    act(() => {
      updateNativeChatComposerDraft(
        makePaneKey(tabId, leaf1),
        { text: 'Single title draft' },
        'immediate'
      )
    })

    const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-workspace-agent-row]'))
    expect(rows).toHaveLength(1)
    expect(rows[0].textContent).toContain('Claude Code')
    expect(rows[0].querySelector('[data-session-draft-indicator]')?.textContent).toBe('Draft')
  })

  it('fails closed for multi-leaf title-derived rows across park/remount while explicit split UUID rows still show Draft', () => {
    const worktree = makeWorktree({ id: WORKTREE_ID, repoId: 'repo-1' })
    const leafA = '77777777-7777-4777-8777-777777777771'
    const leafB = '77777777-7777-4777-8777-777777777772'
    const leafC = '77777777-7777-4777-8777-777777777773'
    const leafD = '77777777-7777-4777-8777-777777777774'
    const tabId = 'pty-tab-title-dense-split'
    const explicitTabId = 'pty-tab-explicit-split'
    const denseTab: TerminalTab = {
      id: tabId,
      ptyId: 'pty-a',
      worktreeId: WORKTREE_ID,
      title: '✳ Claude Code',
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 1
    }
    const explicitTab: TerminalTab = {
      id: explicitTabId,
      ptyId: 'pty-exp-1',
      worktreeId: WORKTREE_ID,
      title: 'Codex',
      customTitle: null,
      color: null,
      sortOrder: 1,
      createdAt: 2
    }
    const explicitLeaf1 = '88888888-8888-4888-8888-888888888881'
    const explicitLeaf2 = '88888888-8888-4888-8888-888888888882'
    const explicitPane1 = makePaneKey(explicitTabId, explicitLeaf1)
    const explicitPane2 = makePaneKey(explicitTabId, explicitLeaf2)

    seedWorktreeAgentExpansionStateForTests(worktree.id, {
      expandedLineageParents: new Set(),
      expandedIdleChildGroups: new Set(),
      compactRootListExpanded: true
    })

    // Simulates post-remount replay assigning 3->leafD and 4->leafC while stale runtimePaneTitlesByTabId still has slot 3 from leafC.
    const remountedLeafByPaneId: Record<number, string> = {
      1: leafA,
      2: leafB,
      3: leafD,
      4: leafC
    }
    const unregister = registerRuntimeTerminalTab({
      tabId,
      worktreeId: worktree.id,
      getManager: () => stubPaneManager((id) => remountedLeafByPaneId[id] ?? null),
      getContainer: () => null,
      getPtyIdForPane: () => null,
      getTabWideAgentHintLeafId: () => null
    })

    try {
      captureParkedTerminalPaneCandidates(tabId, worktree.id, [
        { ptyId: 'pty-a', paneId: 1, leafId: leafA, drivesTabTitle: true },
        { ptyId: 'pty-b', paneId: 2, leafId: leafB, drivesTabTitle: false },
        { ptyId: 'pty-c', paneId: 3, leafId: leafC, drivesTabTitle: false },
        { ptyId: 'pty-d', paneId: 4, leafId: leafD, drivesTabTitle: false }
      ])

      useAppStore.setState({
        worktreesByRepo: { 'repo-1': [worktree] },
        agentActivityDisplayMode: 'compact',
        tabsByWorktree: { [WORKTREE_ID]: [denseTab, explicitTab] },
        ptyIdsByTabId: {
          [tabId]: ['pty-a', 'pty-b', 'pty-c', 'pty-d'],
          [explicitTabId]: ['pty-exp-1', 'pty-exp-2']
        },
        runtimePaneTitlesByTabId: {
          [tabId]: {
            1: '✳ Claude Code',
            2: 'Codex',
            3: 'Cursor Agent',
            4: 'Hermes'
          }
        },
        terminalLayoutsByTabId: {
          [tabId]: {
            root: {
              type: 'split',
              direction: 'vertical',
              first: {
                type: 'split',
                direction: 'horizontal',
                first: { type: 'leaf', leafId: leafA },
                second: { type: 'leaf', leafId: leafD }
              },
              second: {
                type: 'split',
                direction: 'horizontal',
                first: { type: 'leaf', leafId: leafB },
                second: { type: 'leaf', leafId: leafC }
              }
            },
            activeLeafId: leafA,
            expandedLeafId: null
          },
          [explicitTabId]: {
            root: {
              type: 'split',
              direction: 'vertical',
              first: { type: 'leaf', leafId: explicitLeaf1 },
              second: { type: 'leaf', leafId: explicitLeaf2 }
            },
            activeLeafId: explicitLeaf1,
            expandedLeafId: null
          }
        }
      })
      useAppStore
        .getState()
        .setAgentStatus(
          explicitPane1,
          { state: 'done', prompt: 'Split explicit A', agentType: 'codex' },
          'Codex',
          undefined,
          { tabId: explicitTabId, worktreeId: WORKTREE_ID }
        )
      useAppStore
        .getState()
        .setAgentStatus(
          explicitPane2,
          { state: 'done', prompt: 'Split explicit B', agentType: 'codex' },
          'Codex',
          undefined,
          { tabId: explicitTabId, worktreeId: WORKTREE_ID }
        )

      const { container } = render(
        <TooltipProvider>
          <WorktreeCardAgents worktreeId={WORKTREE_ID} executionHostId="local" />
        </TooltipProvider>
      )

      act(() => {
        updateNativeChatComposerDraft(
          makePaneKey(tabId, leafA),
          { text: 'Draft in leafA' },
          'immediate'
        )
        updateNativeChatComposerDraft(
          makePaneKey(tabId, leafD),
          { text: 'Draft in leafD' },
          'immediate'
        )
        updateNativeChatComposerDraft(
          explicitPane1,
          { text: 'Draft in explicit split A' },
          'immediate'
        )
      })

      const findRow = (label: string) => {
        const rows = Array.from(
          container.querySelectorAll<HTMLElement>('[data-workspace-agent-row]')
        )
        const match = rows.find((row) => row.textContent?.includes(label))
        if (!match) {
          throw new Error(
            `Missing row matching ${JSON.stringify(label)}; rendered rows: ${JSON.stringify(rows.map((r) => r.textContent))}`
          )
        }
        return match
      }

      // Multi-leaf title-derived rows fail closed (even with remounted PaneManager or parked capture).
      expect(findRow('Claude Code').querySelector('[data-session-draft-indicator]')).toBeNull()
      expect(findRow('Cursor').querySelector('[data-session-draft-indicator]')).toBeNull()
      expect(findRow('Hermes').querySelector('[data-session-draft-indicator]')).toBeNull()

      // Explicit durable UUID rows in a multi-leaf split still attribute Draft accurately to leaf 1 only.
      expect(
        findRow('Split explicit A').querySelector('[data-session-draft-indicator]')?.textContent
      ).toBe('Draft')
      expect(findRow('Split explicit B').querySelector('[data-session-draft-indicator]')).toBeNull()
    } finally {
      unregister()
      retireParkedTerminalTab(tabId)
    }
  })
})
