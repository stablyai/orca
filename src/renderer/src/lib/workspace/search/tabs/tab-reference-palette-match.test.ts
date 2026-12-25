import { describe, expect, it } from 'vitest'
import { parseTabReferenceQuery } from '../../../../../../shared/tab-reference/parsed-tab-reference'
import { buildPaletteTabDocument } from '../../../../../../shared/palette-match/tab-document'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import type { AcceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { SearchableWorkspaceTab } from './workspace-tab-search-types'
import {
  collectAllOpenSessionIds,
  matchWorkspaceTabsByReference,
  type TerminalSessionLookupState
} from './tab-reference-palette-match'

const SESSION_CHAT = '67e09b03-9a77-4afe-8437-531ebb75b110'
const SESSION_TERM = '3502c3d2-3716-484c-8776-2f46cd270ac4'
const LEAF_LEFT = '11111111-1111-4111-8111-111111111111'
const LEAF_RIGHT = '22222222-2222-4222-8222-222222222222'

const WORKTREE: Worktree = {
  id: 'wt-1',
  repoId: 'repo-1',
  path: '/repo/wt-1',
  head: 'abc',
  branch: 'refs/heads/main',
  isBare: false,
  isMainWorktree: true,
  displayName: 'wt-1',
  comment: '',
  linkedIssue: null,
  linkedLinearIssue: null,
  linkedPR: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 1000
}

function makeChatEntry(): SearchableWorkspaceTab {
  return {
    tab: {
      id: `structured-agent-session-${SESSION_CHAT}`,
      entityId: SESSION_CHAT,
      groupId: 'g-1',
      worktreeId: WORKTREE.id,
      contentType: 'agent-session',
      label: 'Design chat',
      customLabel: null,
      color: null,
      sortOrder: 0,
      createdAt: 1000
    },
    worktree: WORKTREE,
    repoName: 'orca',
    worktreeSortIndex: 0,
    groupSortIndex: 0,
    tabSortIndex: 0,
    title: 'Design chat',
    secondaryText: '',
    titleSearchText: 'Design chat',
    secondarySearchTexts: [],
    document: buildPaletteTabDocument({
      id: `structured-agent-session-${SESSION_CHAT}`,
      title: 'Design chat',
      secondaryTexts: [],
      worktreeName: 'wt-1',
      branch: 'main',
      repoName: 'orca'
    }),
    agentMetadata: [],
    occupantAgent: 'claude',
    isCurrentTab: false,
    isCurrentWorktree: true
  }
}

function makeTerminalEntry(): SearchableWorkspaceTab {
  return {
    tab: {
      id: 'tab-term-1',
      entityId: 'term-1',
      groupId: 'g-1',
      worktreeId: WORKTREE.id,
      contentType: 'terminal',
      label: 'Terminal',
      customLabel: null,
      color: null,
      sortOrder: 1,
      createdAt: 1000
    },
    worktree: WORKTREE,
    repoName: 'orca',
    worktreeSortIndex: 0,
    groupSortIndex: 0,
    tabSortIndex: 1,
    title: 'Terminal',
    secondaryText: '',
    titleSearchText: 'Terminal',
    secondarySearchTexts: [],
    document: buildPaletteTabDocument({
      id: 'tab-term-1',
      title: 'Terminal',
      secondaryTexts: [],
      worktreeName: 'wt-1',
      branch: 'main',
      repoName: 'orca'
    }),
    agentMetadata: [],
    occupantAgent: 'claude',
    isCurrentTab: false,
    isCurrentWorktree: true
  }
}

function makeLookup(): TerminalSessionLookupState {
  const emptyStatus = new Map() as unknown as AcceptedAgentStatuses
  return {
    tabsByWorktree: {
      'wt-1': [
        {
          id: 'term-1',
          ptyId: null,
          worktreeId: 'wt-1',
          title: 'Terminal',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1000
        }
      ]
    },
    terminalLayoutsByTabId: {
      'term-1': {
        root: {
          type: 'split',
          direction: 'horizontal',
          ratio: 0.5,
          first: { type: 'leaf', leafId: LEAF_LEFT },
          second: { type: 'leaf', leafId: LEAF_RIGHT }
        },
        activeLeafId: LEAF_LEFT,
        expandedLeafId: null
      }
    },
    agentStatusByPaneKey: emptyStatus,
    agentConversationsByPaneKey: {
      [makePaneKey('term-1', LEAF_RIGHT)]: {
        paneKey: makePaneKey('term-1', LEAF_RIGHT),
        worktreeId: 'wt-1',
        executionHostId: 'local',
        connectionId: null,
        agent: 'claude',
        providerSession: { key: 'session_id', id: SESSION_TERM }
      }
    },
    sleepingAgentSessionsByPaneKey: {}
  }
}

describe('tab-reference-palette-match', () => {
  it('matches an open chat tab by full reference and assigns exact-visible quality', () => {
    const ref = parseTabReferenceQuery(
      `orcaTabId: structured-agent-session-${SESSION_CHAT}\ntabKind: chat\norcaSessionId: ${SESSION_CHAT}`
    )!
    const hits = matchWorkspaceTabsByReference(
      [makeChatEntry(), makeTerminalEntry()],
      ref,
      makeLookup()
    )
    expect(hits).toHaveLength(1)
    expect(hits[0].tabId).toBe(`structured-agent-session-${SESSION_CHAT}`)
    expect(hits[0].qualityClass).toBe('exact-visible')
    expect(hits[0].rank?.destination).toBe(0)
  })

  it('matches an idle split terminal pane via agentConversationsByPaneKey and preserves matchedLeafId', () => {
    const ref = parseTabReferenceQuery(SESSION_TERM)!
    const hits = matchWorkspaceTabsByReference(
      [makeChatEntry(), makeTerminalEntry()],
      ref,
      makeLookup()
    )
    expect(hits).toHaveLength(1)
    expect(hits[0].tabId).toBe('tab-term-1')
    expect(hits[0].matchedLeafId).toBe(LEAF_RIGHT)
  })

  it('collects open session IDs across chat tabs, cross-window overviews, and idle terminal conversations', () => {
    const openIds = collectAllOpenSessionIds({
      unifiedTabsByWorktree: {
        'wt-1': [makeChatEntry().tab]
      },
      lookup: makeLookup(),
      otherWindowOverview: [
        {
          windowKey: 'win-2',
          hostId: 'local',
          workspaceKey: 'wt-2',
          tabId: 'structured-agent-session-other-win',
          entityId: 'other-win-session',
          groupId: 'g-2',
          contentType: 'agent-session',
          title: 'Other',
          createdAt: 1000
        }
      ]
    })
    expect(openIds.has(SESSION_CHAT)).toBe(true)
    expect(openIds.has(SESSION_TERM)).toBe(true)
    expect(openIds.has('other-win-session')).toBe(true)
  })
})
