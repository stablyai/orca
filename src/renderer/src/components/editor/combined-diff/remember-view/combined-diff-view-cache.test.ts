import { afterEach, expect, it } from 'vitest'
import {
  listUnsavedCombinedDiffWorktreeIds,
  subscribeUnsavedCombinedDiffWorktreeIds
} from '@/lib/workspace/sleep/workspace-unsaved-edits'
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
