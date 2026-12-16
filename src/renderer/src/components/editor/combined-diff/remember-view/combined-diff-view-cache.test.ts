import { afterEach, expect, it } from 'vitest'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import {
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

function rememberLoadedView(viewKey: string, sections: DiffSection[]) {
  const lease = claimCombinedDiffView(viewKey, 'worktree')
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
