import { describe, expect, it, vi } from 'vitest'
import type { AppState } from '../../../types'
import { createTestStore, seedStore } from '../../../testing/app-store-test-fixture'
import { structuredAgentSessionPaneLeaf } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import {
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../../../shared/workspace/identity/workspace-scope'
import { personWorkspaceKey } from '../../../../../../shared/workspace/identity/person-workspace-key'
import { makeTab } from '../../../terminals/testing/terminal-tab.test-fixture'
import { readWebChatMark } from '../../agent-status/structured-sessions/chat-read-mark-aliases'
import { createWebChatReadMarkReceiptBatch } from '../../agent-status/structured-sessions/chat-read-mark-web-move'
import {
  browserChatMarks,
  CHAT,
  OLD,
  TAB
} from '../../agent-status/structured-sessions/chat-read-mark-web-test-fixture'
import { makeStructuredChatTab } from '../../tabs/tab-group.test-fixture'
import { makePersistedUI } from '../../ui/ui-slice-test-harness'
import { makeWorktree } from '../worktree.test-fixture'
import { purgeHydratedWorktrees } from './hydrated-worktree-purge'
import type { WorktreeRefreshResult } from './worktree-refresh-result'

describe('purgeHydratedWorktrees', () => {
  it('purges dead worktree and folder keys from every session map but keeps live and uncovered remote keys', () => {
    const live = 'repoA::/a/live'
    const staleActiveOnly = 'repoA::/a/stale-active-only'
    const staleAlias = 'repoA::/a/stale-alias'
    const uncoveredSsh = 'repo-hidden::/srv/app'
    const liveFolder = folderWorkspaceKey('live-folder')
    const deletedFolder = folderWorkspaceKey('deleted-folder')
    const purged: unknown[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hydration purge reads only the fields set here.
    const state = {
      hasHydratedWorktreePurge: false,
      workspaceSessionReady: true,
      hydrationSucceeded: true,
      repos: [{ id: 'repoA', path: '/repos/a' }],
      restoredRuntimeHostIdByWorkspaceSessionKey: {},
      folderWorkspaces: [{ id: 'live-folder' }],
      wslMovedProjects: [],
      detectedWorktreesByRepo: { repoA: { authoritative: true, worktrees: [{ id: live }] } },
      tabsByWorktree: { [live]: [], [deletedFolder]: [] },
      unifiedTabsByWorktree: { [liveFolder]: [] },
      activeTabTypeByWorktree: { [live]: 'terminal', [staleActiveOnly]: 'editor' },
      contestedPrimaryHostBySessionKey: {
        [worktreeWorkspaceKey(staleAlias)]: 'local',
        [uncoveredSsh]: 'ssh:hidden-target'
      },
      purgeWorktreeTerminalState: (targets: unknown[]) => purged.push(...targets)
    } as unknown as AppState
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the purge reads only repoId, hostId and the listing result.
    const results = [
      {
        repoId: 'repoA',
        hostId: 'local',
        refresh: { result: { authoritative: true, worktrees: [{ id: live }] } }
      }
    ] as unknown as WorktreeRefreshResult[]

    purgeHydratedWorktrees(
      (patch) => Object.assign(state, patch),
      () => state,
      results
    )

    expect(state.hasHydratedWorktreePurge).toBe(true)
    expect(new Set(purged)).toEqual(
      new Set([deletedFolder, staleActiveOnly, staleAlias, worktreeWorkspaceKey(staleAlias)])
    )
  })

  it('reruns after hydration on subsequent authoritative listings and purges every per-worktree map while keeping uncovered remote and teammate keys', () => {
    const live = 'repoA::/a/live'
    const staleUiOnly = 'repoA::/a/stale-ui-only'
    const staleGitOnly = 'repoA::/a/stale-git-only'
    const staleVisitOnly = 'repoA::/a/stale-visit-only'
    const staleActivatedOnly = 'repoA::/a/stale-activated-only'
    const uncoveredRemoteBare = 'repo-hidden::/srv/app'
    const uncoveredRemoteVisit = `ssh:hidden-target|${uncoveredRemoteBare}`
    const teammateKey = personWorkspaceKey({
      folderWorkspaceId: 'home-1',
      botId: 'bot-1',
      accountId: 'teammate-1'
    })
    const store = createTestStore()
    seedStore(store, {
      hasHydratedWorktreePurge: true,
      workspaceSessionReady: true,
      hydrationSucceeded: true,
      repos: [
        { id: 'repoA', path: '/repos/a', displayName: 'repoA', badgeColor: '#000', addedAt: 1 }
      ],
      detectedWorktreesByRepo: {
        repoA: {
          repoId: 'repoA',
          authoritative: true,
          source: 'git',
          worktrees: [
            {
              ...makeWorktree({ id: live, repoId: 'repoA', path: '/a/live', isMainWorktree: true }),
              ownership: 'orca-managed',
              selectedCheckout: false,
              visible: true
            }
          ]
        }
      },
      notificationsMutedByWorktree: {
        [live]: true,
        [staleUiOnly]: true,
        [uncoveredRemoteBare]: true,
        [teammateKey]: true
      },
      explorerDisplayRootByWorktree: { [live]: 'worktree', [staleUiOnly]: 'repo' },
      gitStatusByWorktree: { [live]: [], [staleGitOnly]: [] },
      rightSidebarTabByWorktree: { [live]: 'explorer', [staleGitOnly]: 'source-control' },
      lastVisitedAtByWorktreeId: {
        [`local|${live}`]: 100,
        [`local|${staleVisitOnly}`]: 50,
        [uncoveredRemoteVisit]: 75,
        [`local|${teammateKey}`]: 80
      },
      everActivatedWorktreeIds: new Set([
        live,
        staleActivatedOnly,
        uncoveredRemoteBare,
        teammateKey
      ])
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the purge reads only repoId, hostId and the listing result.
    const results = [
      {
        repoId: 'repoA',
        hostId: 'local',
        refresh: { result: { authoritative: true, worktrees: [{ id: live }] } }
      }
    ] as unknown as WorktreeRefreshResult[]

    purgeHydratedWorktrees(store.setState, store.getState, results)

    const after = store.getState()
    expect(after.notificationsMutedByWorktree).toEqual({
      [live]: true,
      [uncoveredRemoteBare]: true,
      [teammateKey]: true
    })
    expect(after.explorerDisplayRootByWorktree).toEqual({ [live]: 'worktree' })
    expect(after.gitStatusByWorktree).toEqual({ [live]: [] })
    expect(after.rightSidebarTabByWorktree).toEqual({ [live]: 'explorer' })
    expect(after.lastVisitedAtByWorktreeId).toEqual({
      [`local|${live}`]: 100,
      [uncoveredRemoteVisit]: 75,
      [`local|${teammateKey}`]: 80
    })
    expect([...after.everActivatedWorktreeIds]).toEqual([live, uncoveredRemoteBare, teammateKey])

    // Second pass with no stale keys must be a no-op (zero store writes).
    const setSpy = vi.fn()
    purgeHydratedWorktrees(setSpy, store.getState, results)
    expect(setSpy).not.toHaveBeenCalled()
  })
})

it.each([
  { placement: 'has the same conversation', sessionId: 'session-2' },
  { placement: 'was rebound', sessionId: 'session-4' }
])('keeps a late chat cutoff when the purged tab $placement', ({ sessionId }) => {
  const removed = 'repoA::/a/removed'
  const surviving = 'repoA::/a/surviving'
  const terminal = makeTab({ id: 'terminal-removed', worktreeId: removed })
  const doomedLeaf = structuredAgentSessionPaneLeaf('session-3')
  const terminalKey = 'terminal-removed:11111111-1111-4111-a111-111111111111'
  const activityClearedAtByPaneKey = {
    [OLD]: 200,
    [terminalKey]: 300,
    [`agent-chat-tab-v1-old-one:${doomedLeaf}`]: 400,
    [`agent-chat-tab-v1-old-two:${doomedLeaf}`]: 500
  }
  const store = createTestStore()
  const now = vi.spyOn(performance, 'now').mockReturnValue(10_000)
  try {
    const marks = browserChatMarks({ activityClearedAtByPaneKey })
    store.getState().hydratePersistedUI(makePersistedUI(marks.stored()), 'startup')
    expect(createWebChatReadMarkReceiptBatch()).toBeDefined()
    now.mockReturnValue(120_001)
    seedStore(store, {
      tabsByWorktree: { [removed]: [terminal] },
      unifiedTabsByWorktree: {
        [removed]: [
          makeStructuredChatTab({ id: TAB.id, worktreeId: removed, entityId: sessionId }),
          makeStructuredChatTab({
            id: 'agent-chat-tab-v1-doomed',
            worktreeId: removed,
            entityId: 'session-3'
          })
        ],
        [surviving]: [
          makeStructuredChatTab({
            id: 'agent-chat-tab-v1-surviving',
            worktreeId: surviving,
            entityId: TAB.sessionId
          })
        ]
      }
    })
    expect(createWebChatReadMarkReceiptBatch()).toBeUndefined()
    expect(store.getState().activityClearedAtByPaneKey).toEqual(activityClearedAtByPaneKey)

    store.getState().purgeWorktreeTerminalState([removed])

    const after = store.getState()
    expect(after.activityClearedAtByPaneKey).toEqual({ [OLD]: 200 })
    expect(readWebChatMark(after, 'activityClearedAtByPaneKey', CHAT)).toBe(200)
  } finally {
    now.mockRestore()
    vi.unstubAllGlobals()
  }
})
