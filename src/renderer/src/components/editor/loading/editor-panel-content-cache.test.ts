import { beforeEach, describe, expect, it } from 'vitest'
import { openFileIndex } from '@/store/slices/editor/tabs/workspace-editor-files'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import {
  collectChangedContentEntries,
  seedCachedDiffContents,
  seedCachedFileContents,
  syncEditorPanelContentCache
} from './editor-panel-content-cache'
import type { DiffContent, FileContent } from './editor-panel-content-types'

const UNREACHABLE_HOST: FileContent = {
  content: '',
  isBinary: false,
  loadError: 'unreachable'
}

type PanelCacheTracker = {
  prevFiles: Record<string, FileContent>
  prevDiffs: Record<string, DiffContent>
}

function createPanelTracker(
  initialFiles: Record<string, FileContent> = {},
  initialDiffs: Record<string, DiffContent> = {}
): PanelCacheTracker {
  return { prevFiles: initialFiles, prevDiffs: initialDiffs }
}

function syncPanel(
  tracker: PanelCacheTracker,
  fileContents: Record<string, FileContent>,
  diffContents: Record<string, DiffContent>,
  openFiles: readonly OpenFile[]
): void {
  const openIds = openFileIndex(openFiles)
  const fileDelta = collectChangedContentEntries(fileContents, tracker.prevFiles, openIds)
  const diffDelta = collectChangedContentEntries(diffContents, tracker.prevDiffs, openIds)
  syncEditorPanelContentCache(fileDelta.changed, diffDelta.changed, openFiles)
  tracker.prevFiles = fileDelta.nextPrev
  tracker.prevDiffs = diffDelta.nextPrev
}

const ENTRY_CHARS = 500_000

function openFile(id: string, mode: OpenFile['mode'] = 'edit'): OpenFile {
  return {
    id,
    filePath: `/repo/${id}.ts`,
    relativePath: `${id}.ts`,
    worktreeId: 'wt-1',
    language: 'typescript',
    isDirty: false,
    mode
  }
}

function fileContent(fill: string, length = ENTRY_CHARS): FileContent {
  return { content: fill.repeat(length), isBinary: false }
}

function diffContent(fill: string, halfLength = ENTRY_CHARS / 2): DiffContent {
  return {
    kind: 'text',
    originalContent: fill.repeat(halfLength),
    modifiedContent: fill.repeat(halfLength),
    originalIsBinary: false,
    modifiedIsBinary: false
  }
}

describe('editor-panel-content-cache', () => {
  beforeEach(() => {
    syncEditorPanelContentCache({}, {}, [])
  })

  it('editor_panel_content_cache_evicts_lru_entries_when_total_char_budget_exceeded', () => {
    const files = Array.from({ length: 11 }, (_, i) => openFile(`f${i + 1}`))
    const diffs = Array.from({ length: 9 }, (_, i) => openFile(`d${i + 1}`, 'diff'))
    const allOpen = [...files, ...diffs]

    const firstFiles: Record<string, FileContent> = {}
    for (let i = 1; i <= 10; i += 1) {
      firstFiles[`f${i}`] = fileContent('a')
    }
    syncEditorPanelContentCache(firstFiles, {}, allOpen)

    const firstDiffs: Record<string, DiffContent> = {}
    for (let i = 1; i <= 8; i += 1) {
      firstDiffs[`d${i}`] = diffContent('b')
    }
    // 10 files (5M) + 8 diffs (4M) = 9M > 8M total budget; oldest files f1 and f2 must evict.
    syncEditorPanelContentCache({}, firstDiffs, allOpen)

    let seededFiles = seedCachedFileContents(files)
    let seededDiffs = seedCachedDiffContents(diffs)
    expect(Object.keys(seededFiles)).toEqual(['f3', 'f4', 'f5', 'f6', 'f7', 'f8', 'f9', 'f10'])
    expect(Object.keys(seededDiffs)).toEqual(['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'd8'])

    // Touch f3 so f4 becomes the least-recently-used entry, then insert d9 to force one eviction.
    syncEditorPanelContentCache({ f3: fileContent('c') }, {}, allOpen)
    syncEditorPanelContentCache({}, { d9: diffContent('d') }, allOpen)

    seededFiles = seedCachedFileContents(files)
    seededDiffs = seedCachedDiffContents(diffs)
    expect(seededFiles.f3?.content.length).toBe(ENTRY_CHARS)
    expect(seededFiles.f3?.content[0]).toBe('c')
    expect(Object.keys(seededFiles)).toEqual(['f3', 'f5', 'f6', 'f7', 'f8', 'f9', 'f10'])
    expect(Object.keys(seededDiffs)).toEqual(['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7', 'd8', 'd9'])
    const retainedChars =
      Object.values(seededFiles).reduce((sum, entry) => sum + entry.content.length, 0) +
      Object.values(seededDiffs).reduce(
        (sum, entry) =>
          sum + (entry.originalContent?.length ?? 0) + (entry.modifiedContent?.length ?? 0),
        0
      )
    expect(retainedChars).toBeLessThanOrEqual(8_000_000)

    // Reverse order: push diffs older than newly synced files to prove diffs evict fairly too.
    syncEditorPanelContentCache({}, {}, [])
    syncEditorPanelContentCache({}, firstDiffs, allOpen)
    syncEditorPanelContentCache(firstFiles, {}, allOpen)
    expect(Object.keys(seedCachedDiffContents(diffs))).toEqual(['d3', 'd4', 'd5', 'd6', 'd7', 'd8'])
    expect(Object.keys(seedCachedFileContents(files))).toEqual([
      'f1',
      'f2',
      'f3',
      'f4',
      'f5',
      'f6',
      'f7',
      'f8',
      'f9',
      'f10'
    ])
  })

  it('editor_panel_content_cache_still_prunes_closed_tabs_and_failed_diffs', () => {
    const files = Array.from({ length: 14 }, (_, i) => openFile(`f${i + 1}`))
    const diffs = Array.from({ length: 6 }, (_, i) => openFile(`d${i + 1}`, 'diff'))
    const initialOpen = [...files.slice(0, 10), ...diffs]

    const initialFiles: Record<string, FileContent> = {}
    for (let i = 1; i <= 10; i += 1) {
      initialFiles[`f${i}`] = fileContent('a')
    }
    const initialDiffs: Record<string, DiffContent> = {}
    for (let i = 1; i <= 6; i += 1) {
      initialDiffs[`d${i}`] = diffContent('b')
    }
    // Fill exact 8,000,000 char budget (10 files + 6 diffs at 500,000 chars each).
    syncEditorPanelContentCache(initialFiles, initialDiffs, initialOpen)

    // Close f1 and f2, and fail d1 and d2 -> frees 2,000,000 chars.
    const nextOpen = [...files.slice(2), ...diffs]
    const nextDiffs: Record<string, DiffContent> = {
      d1: { ...diffContent('', 0), loadError: 'boom' },
      d2: { ...diffContent('', 0), loadError: 'boom' }
    }
    const newFiles: Record<string, FileContent> = {
      f11: fileContent('c'),
      f12: fileContent('c'),
      f13: fileContent('c'),
      f14: fileContent('c')
    }
    syncEditorPanelContentCache(newFiles, nextDiffs, nextOpen)

    const seededFiles = seedCachedFileContents(files)
    const seededDiffs = seedCachedDiffContents(diffs)
    expect(seededFiles.f1).toBeUndefined()
    expect(seededFiles.f2).toBeUndefined()
    expect(seededDiffs.d1).toBeUndefined()
    expect(seededDiffs.d2).toBeUndefined()
    expect(Object.keys(seededFiles)).toEqual([
      'f3',
      'f4',
      'f5',
      'f6',
      'f7',
      'f8',
      'f9',
      'f10',
      'f11',
      'f12',
      'f13',
      'f14'
    ])
    expect(Object.keys(seededDiffs)).toEqual(['d3', 'd4', 'd5', 'd6'])

    // Closing a non-oldest file (f16) must also subtract its chars from total budget and cacheOrder.
    syncEditorPanelContentCache({}, {}, [])
    const budgetFiles = Array.from({ length: 17 }, (_, i) => openFile(`f${i + 1}`))
    const sixteenFiles: Record<string, FileContent> = {}
    for (let i = 1; i <= 16; i += 1) {
      sixteenFiles[`f${i}`] = fileContent('a')
    }
    syncEditorPanelContentCache(sixteenFiles, {}, budgetFiles.slice(0, 16))
    const openWithoutNewest = [...budgetFiles.slice(0, 15), budgetFiles[16]]
    syncEditorPanelContentCache({ f17: fileContent('z') }, {}, openWithoutNewest)
    expect(Object.keys(seedCachedFileContents(budgetFiles))).toEqual([
      'f1',
      'f2',
      'f3',
      'f4',
      'f5',
      'f6',
      'f7',
      'f8',
      'f9',
      'f10',
      'f11',
      'f12',
      'f13',
      'f14',
      'f15',
      'f17'
    ])
  })

  it('editor_panel_content_cache_deletes_stale_entries_on_oversize_error_or_media_update', () => {
    const files = Array.from({ length: 18 }, (_, i) => openFile(`f${i + 1}`))
    const diffs = [openFile('d1', 'diff'), openFile('d2', 'diff')]
    const open = [...files, ...diffs]

    const fullFiles: Record<string, FileContent> = {}
    for (let i = 1; i <= 14; i += 1) {
      fullFiles[`f${i}`] = fileContent('a')
    }
    const fullDiffs: Record<string, DiffContent> = {
      d1: diffContent('b'),
      d2: diffContent('b')
    }
    // Fill exact 8,000,000 char budget.
    syncEditorPanelContentCache(fullFiles, fullDiffs, open)

    // Oversize file, failed file, media file, and oversize diff must drop stale entries and free their budget.
    syncEditorPanelContentCache(
      {
        f1: fileContent('x', 512_001),
        f2: { content: 'err', isBinary: false, loadError: 'denied' },
        f3: { content: '', isBinary: true, mediaUrl: 'file:///img.png' },
        f15: fileContent('y'),
        f16: fileContent('y'),
        f17: fileContent('y'),
        f18: fileContent('y')
      },
      {
        d1: {
          kind: 'text',
          originalContent: 'z'.repeat(256_001),
          modifiedContent: 'z'.repeat(256_000),
          originalIsBinary: false,
          modifiedIsBinary: false
        }
      },
      open
    )

    const seededFiles = seedCachedFileContents(files)
    const seededDiffs = seedCachedDiffContents(diffs)
    expect(Object.keys(seededFiles)).toEqual([
      'f4',
      'f5',
      'f6',
      'f7',
      'f8',
      'f9',
      'f10',
      'f11',
      'f12',
      'f13',
      'f14',
      'f15',
      'f16',
      'f17',
      'f18'
    ])
    expect(Object.keys(seededDiffs)).toEqual(['d2'])
  })

  it('editor_panel_content_cache_skips_unchanged_entries_on_full_state_sync_and_reloads_in_place', () => {
    const files = Array.from({ length: 10 }, (_, i) => openFile(`f${i + 1}`))
    const diffs = Array.from({ length: 8 }, (_, i) => openFile(`d${i + 1}`, 'diff'))
    const allOpen = [...files, ...diffs]

    const fullFiles: Record<string, FileContent> = {}
    for (let i = 1; i <= 10; i += 1) {
      fullFiles[`f${i}`] = fileContent('a')
    }
    const fullDiffs: Record<string, DiffContent> = {}
    for (let i = 1; i <= 8; i += 1) {
      fullDiffs[`d${i}`] = diffContent('b')
    }

    // Cache diffs first, then pass full fileContents alongside unchanged diffContents via per-panel delta.
    const panel = createPanelTracker()
    syncPanel(panel, {}, fullDiffs, allOpen)
    syncPanel(panel, fullFiles, fullDiffs, allOpen)
    expect(Object.keys(seedCachedDiffContents(diffs))).toEqual(['d3', 'd4', 'd5', 'd6', 'd7', 'd8'])
    expect(Object.keys(seedCachedFileContents(files))).toEqual([
      'f1',
      'f2',
      'f3',
      'f4',
      'f5',
      'f6',
      'f7',
      'f8',
      'f9',
      'f10'
    ])

    // Reload f1 in-place at key position 0 while every other entry keeps its previous object ref.
    const reloadedFiles: Record<string, FileContent> = { ...fullFiles, f1: fileContent('r') }
    syncPanel(panel, reloadedFiles, fullDiffs, allOpen)
    expect(seedCachedFileContents(files).f1?.content[0]).toBe('r')
    expect(Object.keys(seedCachedDiffContents(diffs))).toEqual(['d3', 'd4', 'd5', 'd6', 'd7', 'd8'])
    expect(Object.keys(seedCachedFileContents(files))).toEqual([
      'f1',
      'f2',
      'f3',
      'f4',
      'f5',
      'f6',
      'f7',
      'f8',
      'f9',
      'f10'
    ])

    // Re-syncing the exact same state must not resurrect evicted d1/d2 or churn cached entries.
    syncPanel(panel, reloadedFiles, fullDiffs, allOpen)
    expect(Object.keys(seedCachedDiffContents(diffs))).toEqual(['d3', 'd4', 'd5', 'd6', 'd7', 'd8'])
    expect(Object.keys(seedCachedFileContents(files))).toEqual([
      'f1',
      'f2',
      'f3',
      'f4',
      'f5',
      'f6',
      'f7',
      'f8',
      'f9',
      'f10'
    ])

    // Closing f1 and reopening it with the exact same FileContent object ref must re-seed it.
    syncPanel(
      panel,
      reloadedFiles,
      fullDiffs,
      allOpen.filter((f) => f.id !== 'f1')
    )
    expect(seedCachedFileContents(files).f1).toBeUndefined()
    syncPanel(panel, reloadedFiles, fullDiffs, allOpen)
    expect(seedCachedFileContents(files).f1?.content[0]).toBe('r')
  })

  it('editor_panel_content_cache_releases_shrinking_entry_chars_before_inserting_or_growing', () => {
    const files = Array.from({ length: 16 }, (_, i) => openFile(`f${i + 1}`))
    const diffs = [openFile('d1', 'diff')]
    const open = [...files, ...diffs]

    const fullFiles: Record<string, FileContent> = {}
    for (let i = 1; i <= 15; i += 1) {
      fullFiles[`f${i}`] = fileContent('a')
    }
    // Cross-map: 15 files (7.5M) + d1 (500k) = 8M; adding f16 (490k) while d1 shrinks to 10k keeps 8M.
    syncEditorPanelContentCache(fullFiles, { d1: diffContent('b', 250_000) }, open)
    syncEditorPanelContentCache(
      { f16: fileContent('c', 490_000) },
      { d1: diffContent('s', 5_000) },
      open
    )
    expect(Object.keys(seedCachedFileContents(files))).toEqual(files.map((file) => file.id))
    expect(Object.keys(seedCachedDiffContents(diffs))).toEqual(['d1'])

    // Same-map: f1 (10k) + f2..f16 (7.5M) + f17 (490k) = 8M; growing f1 to 500k while f17 shrinks to 0 keeps 8M.
    syncEditorPanelContentCache({}, {}, [])
    const sameMapFiles = Array.from({ length: 17 }, (_, i) => openFile(`f${i + 1}`))
    const initialSameMap: Record<string, FileContent> = { f1: fileContent('a', 10_000) }
    for (let i = 2; i <= 16; i += 1) {
      initialSameMap[`f${i}`] = fileContent('a', 500_000)
    }
    initialSameMap.f17 = fileContent('a', 490_000)
    syncEditorPanelContentCache(initialSameMap, {}, sameMapFiles)
    syncEditorPanelContentCache(
      {
        f1: fileContent('g', 500_000),
        f17: fileContent('', 0)
      },
      {},
      sameMapFiles
    )
    expect(Object.keys(seedCachedFileContents(sameMapFiles))).toEqual(
      sameMapFiles.map((file) => file.id)
    )
  })

  it('editor_panel_content_cache_enforces_per_map_file_and_diff_entry_limits', () => {
    const files = Array.from({ length: 49 }, (_, i) => openFile(`f${i + 1}`))
    const smallFiles: Record<string, FileContent> = {}
    for (let i = 1; i <= 49; i += 1) {
      smallFiles[`f${i}`] = fileContent('a', 100)
    }
    syncEditorPanelContentCache(smallFiles, {}, files)
    expect(Object.keys(seedCachedFileContents(files))).toEqual(
      files.slice(1).map((file) => file.id)
    )

    syncEditorPanelContentCache({}, {}, [])
    const diffs = Array.from({ length: 33 }, (_, i) => openFile(`d${i + 1}`, 'diff'))
    const smallDiffs: Record<string, DiffContent> = {}
    for (let i = 1; i <= 33; i += 1) {
      smallDiffs[`d${i}`] = diffContent('b', 50)
    }
    syncEditorPanelContentCache({}, smallDiffs, diffs)
    expect(Object.keys(seedCachedDiffContents(diffs))).toEqual(
      diffs.slice(1).map((diff) => diff.id)
    )
  })

  it('editor_panel_content_cache_preserves_lru_on_remount_and_multi_panel_sync', () => {
    const files = Array.from({ length: 11 }, (_, i) => openFile(`f${i + 1}`))
    const diffs = Array.from({ length: 8 }, (_, i) => openFile(`d${i + 1}`, 'diff'))
    const allOpen = [...files, ...diffs]

    const fullFiles: Record<string, FileContent> = {}
    for (let i = 1; i <= 10; i += 1) {
      fullFiles[`f${i}`] = fileContent('a')
    }
    const fullDiffs: Record<string, DiffContent> = {}
    for (let i = 1; i <= 8; i += 1) {
      fullDiffs[`d${i}`] = diffContent('b')
    }

    // 1. Single-panel remount: seeded clones stay equal to initial prev, so mount delta is {} and LRU order holds.
    const panelA = createPanelTracker()
    syncPanel(panelA, {}, fullDiffs, allOpen)
    syncPanel(panelA, fullFiles, fullDiffs, allOpen)
    const remountFiles = seedCachedFileContents(allOpen)
    const remountDiffs = seedCachedDiffContents(allOpen)
    const remountPanel = createPanelTracker(remountFiles, remountDiffs)
    syncPanel(remountPanel, remountFiles, remountDiffs, allOpen)
    syncPanel(remountPanel, { ...remountFiles, f11: fileContent('n') }, remountDiffs, allOpen)
    expect(Object.keys(seedCachedDiffContents(diffs))).toEqual(['d4', 'd5', 'd6', 'd7', 'd8'])
    expect(Object.keys(seedCachedFileContents(files))).toEqual(files.map((file) => file.id))

    // 2. Multi-panel sync: Panel B mounting from seed clones must not ping-pong or flip Panel A's LRU.
    syncEditorPanelContentCache({}, {}, [])
    const splitA = createPanelTracker()
    syncPanel(splitA, {}, fullDiffs, allOpen)
    syncPanel(splitA, fullFiles, fullDiffs, allOpen)
    const panelBFiles = seedCachedFileContents(allOpen)
    const panelBDiffs = seedCachedDiffContents(allOpen)
    const splitB = createPanelTracker(panelBFiles, panelBDiffs)
    syncPanel(splitB, panelBFiles, panelBDiffs, allOpen)
    const panelAFiles = { ...fullFiles, f11: fileContent('n') }
    syncPanel(splitA, panelAFiles, fullDiffs, allOpen)
    expect(Object.keys(seedCachedDiffContents(diffs))).toEqual(['d4', 'd5', 'd6', 'd7', 'd8'])
    expect(Object.keys(seedCachedFileContents(files))).toEqual(files.map((file) => file.id))
    syncPanel(splitB, panelBFiles, panelBDiffs, allOpen)
    expect(Object.keys(seedCachedDiffContents(diffs))).toEqual(['d4', 'd5', 'd6', 'd7', 'd8'])
    expect(Object.keys(seedCachedFileContents(files))).toEqual(files.map((file) => file.id))

    // Reloading f1 in Panel B promotes f1 (same 500k size, so d4 stays); stale Panel A render must not overwrite f1.
    const reloadedPanelBFiles = { ...panelBFiles, f1: fileContent('r') }
    syncPanel(splitB, reloadedPanelBFiles, panelBDiffs, allOpen)
    syncPanel(splitA, panelAFiles, fullDiffs, allOpen)
    expect(seedCachedFileContents(files).f1?.content[0]).toBe('r')
    expect(Object.keys(seedCachedDiffContents(diffs))).toEqual(['d4', 'd5', 'd6', 'd7', 'd8'])

    // 3. Split-pane invalidation: stale Panel B entries must not resurrect file/diff invalidations from Panel A.
    const invalidatedPanelAFiles: Record<string, FileContent> = {
      ...panelAFiles,
      f1: { content: 'err', isBinary: false, loadError: 'denied' },
      f2: { content: '', isBinary: true, mediaUrl: 'file:///img.png' },
      f3: fileContent('x', 512_001)
    }
    const invalidatedPanelADiffs: Record<string, DiffContent> = {
      ...fullDiffs,
      d5: { ...diffContent('', 0), loadError: 'boom' }
    }
    syncPanel(splitA, invalidatedPanelAFiles, invalidatedPanelADiffs, allOpen)
    syncPanel(splitB, reloadedPanelBFiles, panelBDiffs, allOpen)
    const afterStalePanelB = seedCachedFileContents(files)
    const afterStalePanelBDiffs = seedCachedDiffContents(diffs)
    expect(Object.keys(afterStalePanelB)).toEqual([
      'f4',
      'f5',
      'f6',
      'f7',
      'f8',
      'f9',
      'f10',
      'f11'
    ])
    expect(Object.keys(afterStalePanelBDiffs)).toEqual(['d4', 'd6', 'd7', 'd8'])

    // Panel A's unchanged error entry must not clobber Panel B's recovered valid f1.
    const recoveredF1 = fileContent('k')
    syncPanel(splitB, { ...reloadedPanelBFiles, f1: recoveredF1 }, panelBDiffs, allOpen)
    syncPanel(splitA, invalidatedPanelAFiles, invalidatedPanelADiffs, allOpen)
    expect(seedCachedFileContents(files).f1?.content[0]).toBe('k')
  })

  it('editor_panel_content_cache_does_not_resurrect_or_promote_evicted_unchanged_files', () => {
    const files = Array.from({ length: 10 }, (_, i) => openFile(`f${i + 1}`))
    const diffs = Array.from({ length: 9 }, (_, i) => openFile(`d${i + 1}`, 'diff'))
    const allOpen = [...files, ...diffs]

    const fullFiles: Record<string, FileContent> = {}
    for (let i = 1; i <= 10; i += 1) {
      fullFiles[`f${i}`] = fileContent('a')
    }
    const fullDiffs: Record<string, DiffContent> = {}
    for (let i = 1; i <= 8; i += 1) {
      fullDiffs[`d${i}`] = diffContent('b')
    }

    // Sync files first so adding diffs evicts f1 and f2 while f1/f2 remain in fullFiles.
    const panel = createPanelTracker()
    syncPanel(panel, fullFiles, {}, allOpen)
    syncPanel(panel, fullFiles, fullDiffs, allOpen)
    expect(Object.keys(seedCachedFileContents(files))).toEqual([
      'f3',
      'f4',
      'f5',
      'f6',
      'f7',
      'f8',
      'f9',
      'f10'
    ])
    expect(Object.keys(seedCachedDiffContents(diffs))).toEqual([
      'd1',
      'd2',
      'd3',
      'd4',
      'd5',
      'd6',
      'd7',
      'd8'
    ])

    // Repeated full-state sync must not resurrect f1/f2 or bump f3..f10 ahead of d1..d8.
    syncPanel(panel, fullFiles, fullDiffs, allOpen)
    expect(Object.keys(seedCachedFileContents(files))).toEqual([
      'f3',
      'f4',
      'f5',
      'f6',
      'f7',
      'f8',
      'f9',
      'f10'
    ])
    expect(Object.keys(seedCachedDiffContents(diffs))).toEqual([
      'd1',
      'd2',
      'd3',
      'd4',
      'd5',
      'd6',
      'd7',
      'd8'
    ])

    // Adding d9 alongside unchanged fullFiles must evict oldest f3, not d1.
    syncPanel(panel, fullFiles, { ...fullDiffs, d9: diffContent('c') }, allOpen)
    expect(Object.keys(seedCachedFileContents(files))).toEqual([
      'f4',
      'f5',
      'f6',
      'f7',
      'f8',
      'f9',
      'f10'
    ])
    expect(Object.keys(seedCachedDiffContents(diffs))).toEqual(diffs.map((diff) => diff.id))
  })

  it('editor_panel_content_cache_resyncs_reused_error_singleton_and_valid_refs_via_delta', () => {
    const f1 = openFile('f1')
    const open = [f1]
    const v1 = fileContent('a', 100)
    const v2 = fileContent('b', 100)
    const errObj: FileContent = { content: '', isBinary: false, loadError: 'boom' }
    const panel = createPanelTracker()

    // Reused UNREACHABLE_HOST singleton: error -> valid v1 -> UNREACHABLE_HOST must delete stale v1.
    syncPanel(panel, { f1: UNREACHABLE_HOST }, {}, open)
    expect(seedCachedFileContents(open).f1).toBeUndefined()
    syncPanel(panel, { f1: v1 }, {}, open)
    expect(seedCachedFileContents(open).f1?.content[0]).toBe('a')
    syncPanel(panel, { f1: UNREACHABLE_HOST }, {}, open)
    expect(seedCachedFileContents(open).f1).toBeUndefined()

    // Reload clear (absent) -> UNREACHABLE_HOST after valid v1 also deletes stale v1.
    syncPanel(panel, { f1: v1 }, {}, open)
    expect(seedCachedFileContents(open).f1?.content[0]).toBe('a')
    syncPanel(panel, {}, {}, open)
    syncPanel(panel, { f1: UNREACHABLE_HOST }, {}, open)
    expect(seedCachedFileContents(open).f1).toBeUndefined()

    // Reused valid object ref: v1 -> err -> v1 and v1 -> v2 -> v1 must both re-cache v1.
    syncPanel(panel, { f1: v1 }, {}, open)
    syncPanel(panel, { f1: errObj }, {}, open)
    expect(seedCachedFileContents(open).f1).toBeUndefined()
    syncPanel(panel, { f1: v1 }, {}, open)
    expect(seedCachedFileContents(open).f1?.content[0]).toBe('a')
    syncPanel(panel, { f1: v2 }, {}, open)
    expect(seedCachedFileContents(open).f1?.content[0]).toBe('b')
    syncPanel(panel, { f1: v1 }, {}, open)
    expect(seedCachedFileContents(open).f1?.content[0]).toBe('a')

    // Same-batch close + reopen with identical object ref must re-seed because nextPrev pruned f1.
    const closedDelta = collectChangedContentEntries({ f1: v1 }, {}, openFileIndex([]))
    expect(Object.keys(closedDelta.changed)).toEqual([])
    expect(Object.keys(closedDelta.nextPrev)).toEqual([])
    syncPanel(panel, { f1: v1 }, {}, [])
    expect(seedCachedFileContents(open).f1).toBeUndefined()
    syncPanel(panel, { f1: v1 }, {}, open)
    expect(seedCachedFileContents(open).f1?.content[0]).toBe('a')
  })
})
