import { describe, expect, it } from 'vitest'
import {
  getDefaultPersistedState,
  getDefaultWorkspaceSession
} from '../../../shared/orca-profiles/constants'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { Repo } from '../../../shared/repository/repo-types'
import '../../../shared/workspace/identity/workspace-scope'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import {
  captureNativeLocalWorktreeMetadataScanExpectation,
  pruneSessionlessMissingLocalWorktreeMetadataForRepo,
  selectProbeableLocalWorktreeMetadataCandidates
} from './missing-local-worktree-metadata-pruning'
import { pruneMissingLocalWorktreeSessionsForRepo } from './missing-local-worktree-session-pruning'

const REPO_ID = 'repo-1'

function makeRepo(overrides: Partial<Repo> = {}): Repo {
  return {
    id: REPO_ID,
    path: '/workspace/repo',
    displayName: 'repo',
    badgeColor: '#000',
    addedAt: 0,
    ...overrides
  }
}

function makeMeta(worktreeId: string): WorktreeMeta {
  return {
    instanceId: `instance-${worktreeId}`,
    hostId: 'local',
    displayName: worktreeId,
    comment: '',
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 0
  }
}

function makeState(repo = makeRepo()): PersistedState {
  const state = getDefaultPersistedState('/home/test')
  state.repos = [repo]
  return state
}

function capture(state: PersistedState, repo = state.repos[0]!) {
  return captureNativeLocalWorktreeMetadataScanExpectation(state, repo)
}

function pruneCaptured(
  state: PersistedState,
  scan: ReturnType<typeof capture>,
  ids: readonly string[]
): string[] {
  const wanted = new Set(ids)
  return pruneSessionlessMissingLocalWorktreeMetadataForRepo(
    state,
    scan,
    scan.metadata.filter(({ worktreeId }) => wanted.has(worktreeId)),
    'linux'
  )
}

describe('pruneSessionlessMissingLocalWorktreeMetadataForRepo', () => {
  it('fails closed when an identical repo row is removed and re-added during the scan', () => {
    const state = makeState()
    const worktreeId = `${REPO_ID}::/workspace/re-added-repo`
    state.worktreeMeta[worktreeId] = makeMeta(worktreeId)
    const scan = capture(state)
    const replacement = { ...state.repos[0]! }
    state.repos.splice(0, 1, replacement)

    expect(pruneCaptured(state, scan, [worktreeId])).toEqual([])
    expect(state.repos[0]).toBe(replacement)
    expect(state.worktreeMeta[worktreeId]).toBeDefined()
  })

  it('keeps an archived workspace whose checkout was deleted on purpose', () => {
    const state = makeState()
    const archivedId = `${REPO_ID}::/workspace/archived`
    const deletedId = `${REPO_ID}::/workspace/deleted`
    state.worktreeMeta[archivedId] = {
      ...makeMeta(archivedId),
      comment: 'pick up after review',
      linkedPR: 42,
      isArchived: true,
      archivedCheckout: { branch: 'feature/archived', archivedAt: 1 }
    }
    state.worktreeMeta[deletedId] = makeMeta(deletedId)
    const scan = capture(state)

    expect(pruneCaptured(state, scan, [archivedId, deletedId])).toEqual([deletedId])
    expect(state.worktreeMeta[archivedId]).toMatchObject({
      comment: 'pick up after review',
      linkedPR: 42
    })
  })

  it('keeps the receipt of tabs that arrived after a move', () => {
    const state = makeState()
    const stayedId = `${REPO_ID}::/workspace/stayed`
    state.worktreeMeta[stayedId] = { ...makeMeta(stayedId), stayedTabsFromMigration: 'move-1' }
    const scan = capture(state)

    expect(selectProbeableLocalWorktreeMetadataCandidates(state, scan, 'linux')).toEqual([])
    expect(pruneCaptured(state, scan, [stayedId])).toEqual([])
  })

  it('preserves foreign aliases, ambiguous local aliases, and divergent projections', () => {
    const foreignState = makeState()
    const foreignId = `${REPO_ID}::/workspace/foreign-alias`
    const localMeta = makeMeta(foreignId)
    const remoteMeta = { ...localMeta, hostId: 'ssh:builder' as const }
    foreignState.worktreeMeta[foreignId] = localMeta
    foreignState.worktreeMetaByIdentity = { local: localMeta, remote: remoteMeta }
    foreignState.worktreeIdentityAliases = {
      [`local|${foreignId}`]: ['local'],
      [`ssh:builder|${foreignId}`]: ['remote']
    }
    const foreignScan = capture(foreignState)

    expect(pruneCaptured(foreignState, foreignScan, [foreignId])).toEqual([])
    expect(foreignState.worktreeMetaByIdentity).toEqual({ local: localMeta, remote: remoteMeta })

    const ambiguousState = makeState()
    const ambiguousId = `${REPO_ID}::/workspace/ambiguous`
    const first = makeMeta(ambiguousId)
    ambiguousState.worktreeMeta[ambiguousId] = first
    ambiguousState.worktreeMetaByIdentity = { first, second: { ...first } }
    ambiguousState.worktreeIdentityAliases = { [`local|${ambiguousId}`]: ['first', 'second'] }
    expect(pruneCaptured(ambiguousState, capture(ambiguousState), [ambiguousId])).toEqual([])

    const divergentState = makeState()
    const divergentId = `${REPO_ID}::/workspace/divergent`
    const legacy = makeMeta(divergentId)
    const canonical = { ...legacy, comment: 'newer canonical comment' }
    divergentState.worktreeMeta[divergentId] = legacy
    divergentState.worktreeMetaByIdentity = { canonical }
    divergentState.worktreeIdentityAliases = { [`local|${divergentId}`]: ['canonical'] }
    const divergentScan = capture(divergentState)
    expect(pruneCaptured(divergentState, divergentScan, [divergentId])).toEqual([])
  })
})

describe('pruneMissingLocalWorktreeSessionsForRepo', () => {
  it('drops saved tabs of deleted worktrees but keeps unsaved drafts, archived and active workspaces', () => {
    const state = makeState()
    const goneId = `${REPO_ID}::/workspace/gone`
    const draftId = `${REPO_ID}::/workspace/draft`
    const archivedId = `${REPO_ID}::/workspace/archived`
    const activeId = `${REPO_ID}::/workspace/active`
    state.worktreeMeta[archivedId] = {
      ...makeMeta(archivedId),
      isArchived: true,
      archivedCheckout: { branch: 'feature/archived', archivedAt: 1 }
    }
    const draft = {
      filePath: '/workspace/draft/notes.md',
      relativePath: 'notes.md',
      worktreeId: draftId,
      language: 'markdown',
      dirtyDraftContent: 'unsaved'
    }
    state.workspaceSession = {
      ...getDefaultWorkspaceSession(),
      activeWorktreeId: activeId,
      unifiedTabs: {
        [goneId]: [],
        [draftId]: [],
        [archivedId]: [],
        [activeId]: []
      },
      activeTabIdByWorktree: { [goneId]: null },
      openFilesByWorktree: { [draftId]: [draft] }
    }

    const removed = pruneMissingLocalWorktreeSessionsForRepo(
      state,
      capture(state),
      [goneId, draftId, archivedId, activeId],
      'linux'
    )

    expect(removed).toEqual([goneId])
    expect(state.workspaceSession.unifiedTabs).toEqual({
      [draftId]: [],
      [archivedId]: [],
      [activeId]: []
    })
    expect(state.workspaceSession.activeTabIdByWorktree).toEqual({})
    expect(state.workspaceSession.openFilesByWorktree).toEqual({ [draftId]: [draft] })
  })

  it('keeps a workspace whose only unsaved text is stranded on a read-only tab (#28302)', () => {
    const state = makeState()
    const worktreeId = `${REPO_ID}::/workspace/draft`
    const file = {
      filePath: '/workspace/draft/notes.md',
      relativePath: 'notes.md',
      worktreeId,
      language: 'markdown'
    }
    state.workspaceSession = {
      ...getDefaultWorkspaceSession(),
      openFilesByWorktree: {
        [worktreeId]: [
          { ...file, readOnly: true, strandedDrafts: [{ ...file, dirtyDraftContent: 'unsaved' }] }
        ]
      }
    }

    expect(
      pruneMissingLocalWorktreeSessionsForRepo(state, capture(state), [worktreeId], 'linux')
    ).toEqual([])
  })

  // A reference removal never deletes must not count as pruned, or every scan re-arms cleanup.

  it('keeps a workspace whose draft is saved under a differently cased Windows key', () => {
    const state = makeState(makeRepo({ path: 'C:\\Work\\repo' }))
    const draftKey = `${REPO_ID}::C:\\Work\\gone`
    const tabsKey = `${REPO_ID}::c:\\work\\gone`
    state.workspaceSession = {
      ...getDefaultWorkspaceSession(),
      unifiedTabs: { [tabsKey]: [] },
      openFilesByWorktree: {
        [draftKey]: [
          {
            filePath: 'C:\\Work\\gone\\notes.md',
            relativePath: 'notes.md',
            worktreeId: draftKey,
            language: 'markdown',
            dirtyDraftContent: 'unsaved'
          }
        ]
      }
    }

    expect(
      pruneMissingLocalWorktreeSessionsForRepo(state, capture(state), [tabsKey], 'win32')
    ).toEqual([])
    expect(state.workspaceSession.unifiedTabs).toEqual({ [tabsKey]: [] })
  })
})
