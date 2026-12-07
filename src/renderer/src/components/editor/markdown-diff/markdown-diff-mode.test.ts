import { describe, expect, it } from 'vitest'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { getEditorPanelRenderModel } from '../panel/editor-panel-render-model'
import {
  getDefaultMarkdownViewMode,
  getMarkdownViewModes
} from '../view-mode/markdown-preview-controls'
import {
  MARKDOWN_DIFF_MAX_BYTES,
  hasUnresolvedConflictMarkers,
  resolveEffectiveMarkdownDiffViewMode,
  resolveMarkdownDiffEligibility,
  resolveSectionMarkdownDiffState,
  resolveSingleFileMarkdownDiffViewState
} from './markdown-diff-mode'
import { computeSyncedScrollTop, createScrollSyncSuppressor } from './markdown-diff-scroll-sync'

function makeUnstagedMarkdownDiffFile(): OpenFile {
  return {
    id: 'diff:/repo/README.md:unstaged',
    filePath: '/repo/README.md',
    relativePath: 'README.md',
    worktreeId: 'wt-1',
    language: 'markdown',
    isDirty: false,
    mode: 'diff',
    diffSource: 'unstaged'
  }
}

describe('markdown diff view-mode defaults and fallbacks', () => {
  it('opens eligible single-file Markdown diffs in rendered preview mode by default with source toggle', () => {
    const target = { language: 'markdown', mode: 'diff' as const, diffSource: 'unstaged' as const }
    expect(getMarkdownViewModes(target)).toEqual(['source', 'preview'])
    expect(
      resolveSingleFileMarkdownDiffViewState({
        diffContent: { kind: 'text', originalContent: '# Before', modifiedContent: '# After' },
        hasUnresolvedConflict: false,
        draftContent: undefined,
        storedMode: undefined
      })
    ).toEqual({ mode: 'preview', hideToggle: false, automaticSourceFallback: false })
  })

  it('keeps non-Markdown diffs and combined diffs out of single-file markdown view modes', () => {
    expect(
      getMarkdownViewModes({ language: 'typescript', mode: 'diff', diffSource: 'unstaged' })
    ).toEqual([])
    expect(
      getMarkdownViewModes({ language: 'markdown', mode: 'diff', diffSource: 'combined-all' })
    ).toEqual([])
    expect(
      getDefaultMarkdownViewMode({
        language: 'markdown',
        mode: 'diff',
        diffSource: 'combined-all'
      })
    ).toBe('source')
  })

  it('falls back to raw source diff for binary, large-diff-limited, and conflicted Markdown', () => {
    const conflictText = ['<<<<<<< HEAD', 'Old line', '=======', 'New line', '>>>>>>> branch'].join(
      '\n'
    )
    expect(hasUnresolvedConflictMarkers(conflictText)).toBe(true)
    expect(hasUnresolvedConflictMarkers('# Heading\n=======\nNormal setext heading')).toBe(false)

    expect(
      resolveSingleFileMarkdownDiffViewState({
        diffContent: { kind: 'binary' },
        hasUnresolvedConflict: false,
        draftContent: undefined,
        storedMode: undefined
      })
    ).toEqual({ mode: 'source', hideToggle: true, automaticSourceFallback: true })

    expect(
      resolveSingleFileMarkdownDiffViewState({
        diffContent: {
          kind: 'text',
          originalContent: '# Before',
          modifiedContent: conflictText
        },
        hasUnresolvedConflict: false,
        draftContent: undefined,
        storedMode: 'preview'
      })
    ).toEqual({ mode: 'source', hideToggle: true, automaticSourceFallback: false })

    expect(
      resolveSingleFileMarkdownDiffViewState({
        diffContent: {
          kind: 'text',
          originalContent: '# Before',
          modifiedContent: '# After',
          largeDiffRenderLimit: { limited: true }
        },
        hasUnresolvedConflict: false,
        draftContent: undefined,
        storedMode: undefined
      })
    ).toEqual({ mode: 'source', hideToggle: true, automaticSourceFallback: true })
  })

  it('auto-falls back to source for oversized Markdown on open and shows notice if toggled explicitly', () => {
    const oversized = 'a'.repeat(MARKDOWN_DIFF_MAX_BYTES + 1)
    const eligibility = resolveMarkdownDiffEligibility({
      isMarkdown: true,
      originalContent: '# Small',
      modifiedContent: oversized
    })
    expect(eligibility).toEqual({ eligible: false, reason: 'oversized' })

    expect(resolveEffectiveMarkdownDiffViewMode({ requestedMode: undefined, eligibility })).toBe(
      'source'
    )
    expect(resolveEffectiveMarkdownDiffViewMode({ requestedMode: 'rendered', eligibility })).toBe(
      'oversized-notice'
    )
    expect(resolveEffectiveMarkdownDiffViewMode({ requestedMode: 'source', eligibility })).toBe(
      'source'
    )

    expect(
      resolveSingleFileMarkdownDiffViewState({
        diffContent: { kind: 'text', originalContent: '# Small', modifiedContent: oversized },
        hasUnresolvedConflict: false,
        draftContent: undefined,
        storedMode: undefined
      })
    ).toEqual({ mode: 'source', hideToggle: false, automaticSourceFallback: true })

    expect(
      resolveSectionMarkdownDiffState({
        language: 'markdown',
        loading: false,
        error: undefined,
        loadOnDemand: false,
        diffKind: 'text',
        isLargeDiffLimited: false,
        originalContent: '# Small',
        modifiedContent: oversized,
        requestedMode: undefined,
        resourceBasePath: '/Users/demo/repo'
      })
    ).toEqual({ effectiveMode: 'source', isRendered: false, showToggle: true })
  })

  it('keeps automatic source fallback stable while editing below the size limit until user requests rendered mode', () => {
    const oversized = 'a'.repeat(MARKDOWN_DIFF_MAX_BYTES + 1)
    const editedBelowLimit = 'a'.repeat(MARKDOWN_DIFF_MAX_BYTES)
    const activeFile = makeUnstagedMarkdownDiffFile()
    const diffContents = {
      [activeFile.id]: {
        kind: 'text' as const,
        originalContent: '# Small',
        modifiedContent: oversized,
        originalIsBinary: false,
        modifiedIsBinary: false
      }
    }

    const initialModel = getEditorPanelRenderModel({
      activeFile,
      fileContents: {},
      diffContents,
      editorDrafts: {},
      gitStatusEntries: undefined,
      gitBranchEntries: undefined,
      markdownViewMode: {},
      markdownRichModeSizeOverridden: false,
      isChangesMode: false,
      canOpenWorkspaceFileBrowser: false
    })
    expect(initialModel.mdViewMode).toBe('source')
    expect(initialModel.shouldLockAutoMarkdownSourceFallback).toBe(true)

    const editingBelowThresholdModel = getEditorPanelRenderModel({
      activeFile,
      fileContents: {},
      diffContents,
      editorDrafts: { [activeFile.id]: editedBelowLimit },
      gitStatusEntries: undefined,
      gitBranchEntries: undefined,
      markdownViewMode: {},
      markdownRichModeSizeOverridden: false,
      isChangesMode: false,
      canOpenWorkspaceFileBrowser: false
    })
    expect(editingBelowThresholdModel.mdViewMode).toBe('source')
    expect(editingBelowThresholdModel.shouldLockAutoMarkdownSourceFallback).toBe(true)

    const explicitRenderedModel = getEditorPanelRenderModel({
      activeFile,
      fileContents: {},
      diffContents,
      editorDrafts: { [activeFile.id]: editedBelowLimit },
      gitStatusEntries: undefined,
      gitBranchEntries: undefined,
      markdownViewMode: { [activeFile.id]: 'preview' },
      markdownRichModeSizeOverridden: false,
      isChangesMode: false,
      canOpenWorkspaceFileBrowser: false
    })
    expect(explicitRenderedModel.mdViewMode).toBe('preview')
    expect(explicitRenderedModel.shouldLockAutoMarkdownSourceFallback).toBe(false)

    const initiallyEligibleModel = getEditorPanelRenderModel({
      activeFile,
      fileContents: {},
      diffContents: {
        [activeFile.id]: {
          kind: 'text',
          originalContent: '# Small',
          modifiedContent: '# Small updated',
          originalIsBinary: false,
          modifiedIsBinary: false
        }
      },
      editorDrafts: {},
      gitStatusEntries: undefined,
      gitBranchEntries: undefined,
      markdownViewMode: {},
      markdownRichModeSizeOverridden: false,
      isChangesMode: false,
      canOpenWorkspaceFileBrowser: false
    })
    expect(initiallyEligibleModel.mdViewMode).toBe('preview')
    expect(initiallyEligibleModel.shouldLockAutoMarkdownSourceFallback).toBe(false)
  })

  it('defaults eligible combined-diff Markdown sections to rendered only when a valid resource base exists', () => {
    const base = {
      language: 'markdown',
      loading: false,
      error: undefined,
      loadOnDemand: false,
      diffKind: 'text' as const,
      isLargeDiffLimited: false,
      originalContent: '# Old',
      modifiedContent: '# New'
    }
    expect(
      resolveSectionMarkdownDiffState({
        ...base,
        requestedMode: undefined,
        resourceBasePath: '/Users/demo/repo'
      })
    ).toEqual({
      effectiveMode: 'rendered',
      isRendered: true,
      showToggle: true
    })
    expect(
      resolveSectionMarkdownDiffState({
        ...base,
        requestedMode: undefined,
        resourceBasePath: 'C:\\Users\\demo\\repo'
      })
    ).toEqual({
      effectiveMode: 'rendered',
      isRendered: true,
      showToggle: true
    })
    expect(
      resolveSectionMarkdownDiffState({
        ...base,
        requestedMode: 'source',
        resourceBasePath: '/Users/demo/repo'
      })
    ).toEqual({
      effectiveMode: 'source',
      isRendered: false,
      showToggle: true
    })
    expect(
      resolveSectionMarkdownDiffState({
        ...base,
        requestedMode: 'rendered',
        resourceBasePath: undefined
      })
    ).toEqual({
      effectiveMode: 'source',
      isRendered: false,
      showToggle: false
    })
    expect(
      resolveSectionMarkdownDiffState({
        ...base,
        requestedMode: 'rendered',
        resourceBasePath: 'docs'
      })
    ).toEqual({
      effectiveMode: 'source',
      isRendered: false,
      showToggle: false
    })
  })
})

describe('computeSyncedScrollTop', () => {
  it('interpolates scroll positions across matched block anchors and clamps boundaries', () => {
    const anchors = [
      { sourceTop: 100, targetTop: 200 },
      { sourceTop: 400, targetTop: 800 }
    ]

    expect(
      computeSyncedScrollTop({
        sourceScrollTop: 0,
        sourceMaxScroll: 1000,
        targetMaxScroll: 1500,
        anchors
      })
    ).toBe(0)

    expect(
      computeSyncedScrollTop({
        sourceScrollTop: 250,
        sourceMaxScroll: 1000,
        targetMaxScroll: 1500,
        anchors
      })
    ).toBe(500)

    expect(
      computeSyncedScrollTop({
        sourceScrollTop: 1000,
        sourceMaxScroll: 1000,
        targetMaxScroll: 1500,
        anchors
      })
    ).toBe(1500)
  })

  it('falls back to proportional mapping when panes share no anchors', () => {
    expect(
      computeSyncedScrollTop({
        sourceScrollTop: 250,
        sourceMaxScroll: 1000,
        targetMaxScroll: 600,
        anchors: []
      })
    ).toBe(150)
  })

  it('excludes anchors at or beyond sourceMaxScroll so the explicit bottom endpoint stays intact', () => {
    expect(
      computeSyncedScrollTop({
        sourceScrollTop: 999,
        sourceMaxScroll: 1000,
        targetMaxScroll: 2000,
        anchors: [{ sourceTop: 1100, targetTop: 1000 }]
      })
    ).toBe(1998)

    expect(
      computeSyncedScrollTop({
        sourceScrollTop: 999,
        sourceMaxScroll: 1000,
        targetMaxScroll: 2000,
        anchors: [{ sourceTop: 1000, targetTop: 1000 }]
      })
    ).toBe(1998)
  })
})

describe('createScrollSyncSuppressor', () => {
  it('suppresses scroll sync across programmatic jump scroll events until settled or cleared', () => {
    let clock = 1000
    let nextTimerId = 1
    const timers = new Map<number, { fireAt: number; callback: () => void }>()
    const suppressor = createScrollSyncSuppressor({
      now: () => clock,
      setTimer: (callback, ms) => {
        const id = nextTimerId++
        timers.set(id, { fireAt: clock + ms, callback })
        return id
      },
      clearTimer: (id) => {
        timers.delete(id)
      }
    })

    const advance = (ms: number): void => {
      clock += ms
      for (const [id, entry] of Array.from(timers.entries())) {
        if (entry.fireAt <= clock) {
          timers.delete(id)
          entry.callback()
        }
      }
    }

    expect(suppressor.isSuppressed()).toBe(false)
    suppressor.beginProgrammaticJump()
    expect(suppressor.isSuppressed()).toBe(true)

    advance(80)
    suppressor.noteProgrammaticScrollEvent()
    advance(80)
    expect(suppressor.isSuppressed()).toBe(true)

    advance(120)
    expect(suppressor.isSuppressed()).toBe(false)

    suppressor.beginProgrammaticJump()
    expect(suppressor.isSuppressed()).toBe(true)
    suppressor.clear()
    expect(suppressor.isSuppressed()).toBe(false)
  })
})
