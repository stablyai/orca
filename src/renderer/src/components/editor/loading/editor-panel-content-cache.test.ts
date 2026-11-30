import { describe, expect, it } from 'vitest'
import { makeOpenFile } from '@/store/slices/editor/types/open-file.test-fixture'
import type { DiffContent } from './editor-panel-content-types'
import { seedCachedDiffContents, syncEditorPanelContentCache } from './editor-panel-content-cache'

const TAB = makeOpenFile({ id: 'tab', worktreeId: 'wt' })

function diff(modifiedContent: string): DiffContent {
  return {
    kind: 'text',
    originalContent: 'before',
    modifiedContent,
    originalIsBinary: false,
    modifiedIsBinary: false
  }
}

function failed(error: string): DiffContent {
  return { ...diff(`Error loading diff: ${error}`), loadError: error }
}

describe('syncEditorPanelContentCache', () => {
  it('drops a failed diff and the entry it replaced, and keeps caching good diffs', () => {
    const openFiles = [TAB]
    syncEditorPanelContentCache({}, { [TAB.id]: diff('good') }, openFiles)
    syncEditorPanelContentCache({}, { [TAB.id]: failed('ENOENT') }, openFiles)
    expect(seedCachedDiffContents(openFiles)).toEqual({})

    syncEditorPanelContentCache({}, { [TAB.id]: diff('good-again') }, openFiles)
    expect(seedCachedDiffContents(openFiles)[TAB.id]).toMatchObject({
      modifiedContent: 'good-again',
      isStale: true
    })
  })
})
