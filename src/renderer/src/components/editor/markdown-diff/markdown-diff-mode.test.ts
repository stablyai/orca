import { describe, expect, it } from 'vitest'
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
import { computeSyncedScrollTop } from './markdown-diff-scroll-sync'

describe('markdown diff view-mode defaults and fallbacks', () => {
  it('opens single-file Markdown diffs in rendered preview mode by default with source toggle', () => {
    const target = { language: 'markdown', mode: 'diff' as const, diffSource: 'unstaged' as const }
    expect(getMarkdownViewModes(target)).toEqual(['source', 'preview'])
    expect(getDefaultMarkdownViewMode(target)).toBe('preview')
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
    ).toEqual({ mode: 'source', hideToggle: true })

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
    ).toEqual({ mode: 'source', hideToggle: true })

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
    ).toEqual({ mode: 'source', hideToggle: true })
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
    ).toEqual({ mode: 'source', hideToggle: false })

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
        requestedMode: undefined
      })
    ).toEqual({ effectiveMode: 'source', isRendered: false, showToggle: true })
  })

  it('defaults eligible combined-diff Markdown sections to rendered and honors source override', () => {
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
    expect(resolveSectionMarkdownDiffState({ ...base, requestedMode: undefined })).toEqual({
      effectiveMode: 'rendered',
      isRendered: true,
      showToggle: true
    })
    expect(resolveSectionMarkdownDiffState({ ...base, requestedMode: 'source' })).toEqual({
      effectiveMode: 'source',
      isRendered: false,
      showToggle: true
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
})
