import { afterEach, expect, it } from 'vitest'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import { buildCombinedDiffSections } from './build-combined-diff-sections'
import {
  type CombinedDiffViewSuccession,
  claimCombinedDiffView,
  clearCombinedDiffViewMemory,
  markCombinedDiffViewForReload,
  readCombinedDiffViewMemory,
  releaseCombinedDiffView,
  rememberCombinedDiffView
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

it('keeps an older inactive view loaded when a reload-marked view is closed', () => {
  releaseCombinedDiffView(rememberLoadedView('older', [loadedSection('older.ts')]))
  const draft = loadedSection('draft.ts', { modifiedContent: 'typed\n', dirty: true })
  const sections = [loadedSection('clean.ts'), draft]
  const lease = rememberLoadedView('reloaded', sections)
  markCombinedDiffViewForReload(lease, sections)
  releaseCombinedDiffView(lease)

  expect(readCombinedDiffViewMemory('older')?.view?.sections[0]?.modifiedContent).toBe(body)
  expect(readCombinedDiffViewMemory('reloaded')?.view).toMatchObject({
    requiresReload: true,
    sections: [draft]
  })
})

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
