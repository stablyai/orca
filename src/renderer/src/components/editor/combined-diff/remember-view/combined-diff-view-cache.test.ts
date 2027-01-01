import { afterEach, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import {
  getUnsavedCombinedDiffWorktreeIdsVersion,
  listUnsavedCombinedDiffWorktreeIds,
  subscribeUnsavedCombinedDiffWorktreeIds
} from '@/lib/workspace/sleep/workspace-unsaved-edits'
import {
  LOCAL_HOST,
  signatureOf,
  unsavedWorktreeIdsByHost
} from '@/runtime/workspace-cleanup/unsaved-editor-host-report'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import { buildCombinedDiffSections } from './build-combined-diff-sections'
import {
  type CombinedDiffViewSuccession,
  claimCombinedDiffView,
  clearCombinedDiffViewMemory,
  forgetCombinedDiffViewsForWorktrees,
  readCombinedDiffViewMemory,
  releaseCombinedDiffView,
  rememberCombinedDiffView,
  renameCombinedDiffViewOwner
} from './combined-diff-view-cache'

// Two of these together pass the 6M inactive body budget; one alone does not.
const body = 'x'.repeat(3_500_000)

function loadedSection(path: string, edit: Partial<DiffSection> = {}): DiffSection {
  return {
    key: path,
    path,
    status: 'modified',
    originalContent: '',
    modifiedContent: body,
    collapsed: false,
    loading: false,
    dirty: false,
    diffResult: null,
    largeDiffRenderLimit: null,
    ...edit
  }
}

function rememberLoadedView(
  viewKey: string,
  sections: DiffSection[],
  succession?: CombinedDiffViewSuccession
) {
  const lease = claimCombinedDiffView(viewKey, 'worktree', succession)
  rememberCombinedDiffView(lease, {
    view: {
      entrySignature: '',
      gitStatusSignature: '',
      sections,
      sectionHeights: {},
      loadedIndices: []
    }
  })
  return lease
}

afterEach(() => clearCombinedDiffViewMemory())

it('keeps the only unsaved text when a newer clean snapshot covers the same diff', () => {
  const scope = (scopeId: string): CombinedDiffViewSuccession => ({
    scopeId,
    contentKey: 'unstaged',
    isScopeOpen: () => false
  })
  const saved = loadedSection('draft.ts', {
    area: 'unstaged',
    modifiedContent: 'disk',
    diffResult: {
      kind: 'text',
      originalContent: '',
      modifiedContent: 'disk',
      originalIsBinary: false,
      modifiedIsBinary: false
    }
  })
  const draft = { ...saved, modifiedContent: 'typed\n', dirty: true }
  const edited = rememberLoadedView('edited', [draft], scope('edited'))
  const clean = rememberLoadedView('clean', [saved], scope('clean'))
  releaseCombinedDiffView(edited)
  releaseCombinedDiffView(clean)

  const inherited = claimCombinedDiffView('next', 'worktree', scope('next'))
  expect(readCombinedDiffViewMemory('next')?.view?.sections[0]?.modifiedContent).toBe('typed\n')
  releaseCombinedDiffView(inherited)
})

it('reads the changed files of a reopened tab again and keeps the review of a committed one', () => {
  const scope = (scopeId: string): CombinedDiffViewSuccession => ({
    scopeId,
    contentKey: 'unstaged',
    isScopeOpen: () => false
  })
  const closed = claimCombinedDiffView('closed', 'worktree', scope('closed'))
  rememberCombinedDiffView(closed, {
    scrollTop: 40,
    view: {
      entrySignature: '',
      gitStatusSignature: '',
      sections: [
        loadedSection('changed.ts'),
        loadedSection('draft.ts', { dirty: true }),
        loadedSection('committed.ts', { modifiedContent: 'reviewed' })
      ],
      sectionHeights: {},
      loadedIndices: [0, 1, 2]
    }
  })
  releaseCombinedDiffView(closed)

  const reopened = claimCombinedDiffView(
    'next',
    'worktree',
    scope('next'),
    (section) => section.path !== 'committed.ts'
  )
  expect(readCombinedDiffViewMemory('next')).toMatchObject({
    scrollTop: 40,
    view: {
      sections: [
        { path: 'changed.ts' },
        { path: 'draft.ts', dirty: true, baselineStale: true },
        { path: 'committed.ts' }
      ],
      loadedIndices: [2]
    }
  })
  releaseCombinedDiffView(reopened)
})

it('retains a claimed draft missing from the other split preview when rebuilding the view', () => {
  const draft = loadedSection('older.ts', {
    key: 'unstaged:older.ts',
    area: 'unstaged',
    dirty: true,
    modifiedContent: 'older draft'
  })
  const sections = buildCombinedDiffSections({
    treeMode: 'uncommitted',
    entries: [{ path: 'newer.ts', status: 'modified', area: 'unstaged' }],
    previousSections: [draft],
    restoringView: true
  })
  expect(sections.find((section) => section.path === 'older.ts')?.modifiedContent).toBe(
    'older draft'
  )
})

it('notifies combined-diff dirty worktree subscribers only when the dirty worktree set changes', () => {
  const snapshots: (readonly string[])[] = []
  const stop = subscribeUnsavedCombinedDiffWorktreeIds(() => {
    snapshots.push(listUnsavedCombinedDiffWorktreeIds())
  })
  try {
    const lease = claimCombinedDiffView('dirty-track', 'wt-a')
    rememberCombinedDiffView(lease, {
      view: {
        entrySignature: '',
        gitStatusSignature: '',
        sections: [loadedSection('a.ts', { dirty: true })],
        sectionHeights: {},
        loadedIndices: []
      }
    })
    // Repeated keystrokes on an already-dirty worktree must not emit duplicate notifications.
    rememberCombinedDiffView(lease, {
      view: {
        entrySignature: '',
        gitStatusSignature: '',
        sections: [loadedSection('a.ts', { dirty: true, modifiedContent: 'updated' })],
        sectionHeights: {},
        loadedIndices: []
      }
    })
    renameCombinedDiffViewOwner('wt-a', 'wt-b')
    forgetCombinedDiffViewsForWorktrees(['wt-b'])
    expect(snapshots).toEqual([['wt-a'], ['wt-b'], []])
  } finally {
    stop()
  }
})

it('uses unambiguous dirty-ID signatures when worktree IDs contain embedded newlines', () => {
  const first = 'r::/a\nr::/b'
  const second = 'r::/a\nr::/b\nr::/a'
  const renamed = 'r::/b\nr::/a'
  const baseState = useAppStore.getInitialState()

  const lease1 = claimCombinedDiffView('nl-1', first)
  rememberCombinedDiffView(lease1, {
    view: {
      entrySignature: '',
      gitStatusSignature: '',
      sections: [loadedSection('a.ts', { dirty: true })],
      sectionHeights: {},
      loadedIndices: []
    }
  })
  const lease2 = claimCombinedDiffView('nl-2', second)
  rememberCombinedDiffView(lease2, {
    view: {
      entrySignature: '',
      gitStatusSignature: '',
      sections: [loadedSection('b.ts', { dirty: true })],
      sectionHeights: {},
      loadedIndices: []
    }
  })

  const versionBefore = getUnsavedCombinedDiffWorktreeIdsVersion()
  const beforeReport = unsavedWorktreeIdsByHost(baseState, true).get(LOCAL_HOST)
  expect(beforeReport?.worktreeIds).toEqual([first, second])

  const snapshots: (readonly string[])[] = []
  const stop = subscribeUnsavedCombinedDiffWorktreeIds(() => {
    snapshots.push(listUnsavedCombinedDiffWorktreeIds())
  })
  try {
    renameCombinedDiffViewOwner(first, renamed)
  } finally {
    stop()
  }

  const versionAfter = getUnsavedCombinedDiffWorktreeIdsVersion()
  const afterReport = unsavedWorktreeIdsByHost(baseState, true).get(LOCAL_HOST)
  expect(afterReport?.worktreeIds).toEqual([second, renamed])
  expect(snapshots).toEqual([[second, renamed]])
  expect(versionAfter).toBe(versionBefore + 1)
  expect(
    beforeReport && afterReport && signatureOf(beforeReport) !== signatureOf(afterReport)
  ).toBe(true)
})

it('reports environment-owned combined-diff drafts to both the environment host and local desktop host', () => {
  const envId = 'env-remote-1'
  const remoteHostId = toRuntimeExecutionHostId(envId)
  const remoteWt = 'repo-remote::/remote/wt-1'
  const base = useAppStore.getInitialState()
  const state = {
    ...base,
    repos: [
      {
        id: 'repo-remote',
        path: '/remote/repo',
        displayName: 'Remote Repo',
        badgeColor: '#000000',
        addedAt: 1,
        executionHostId: remoteHostId
      }
    ],
    worktreesByRepo: {
      'repo-remote': [makeWorktree({ id: remoteWt, repoId: 'repo-remote', path: '/remote/wt-1' })]
    }
  }

  const lease = claimCombinedDiffView('remote-diff', remoteWt)
  rememberCombinedDiffView(lease, {
    view: {
      entrySignature: '',
      gitStatusSignature: '',
      sections: [loadedSection('remote.ts', { dirty: true })],
      sectionHeights: {},
      loadedIndices: []
    }
  })

  // Desktop window (hasLocalRuntime = true) reports to both the environment host and LOCAL_HOST.
  const desktopReports = unsavedWorktreeIdsByHost(state, true)
  expect(desktopReports.get(envId)?.worktreeIds).toEqual([remoteWt])
  expect(desktopReports.get(LOCAL_HOST)?.worktreeIds).toEqual([remoteWt])

  // Web client (hasLocalRuntime = false) reports only to the environment host.
  const webReports = unsavedWorktreeIdsByHost(state, false)
  expect(webReports.get(envId)?.worktreeIds).toEqual([remoteWt])
  expect(webReports.has(LOCAL_HOST)).toBe(false)

  // Clearing the dirty edit removes it from both hosts.
  rememberCombinedDiffView(lease, {
    view: {
      entrySignature: '',
      gitStatusSignature: '',
      sections: [loadedSection('remote.ts', { dirty: false })],
      sectionHeights: {},
      loadedIndices: []
    }
  })
  const cleanReports = unsavedWorktreeIdsByHost(state, true)
  expect(cleanReports.has(envId)).toBe(false)
  expect(cleanReports.has(LOCAL_HOST)).toBe(false)
})
