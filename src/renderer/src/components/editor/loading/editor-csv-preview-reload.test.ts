// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import type { FileContent } from './editor-panel-content-types'
import { useEditorPanelFileContentLoader } from './useEditorPanelFileContentLoader'
import type { CsvFilePreview } from '../csv/preview/csv-file-content'
import { CsvPagedPreview } from '../csv/preview/csv-paged-preview'
import { useCsvPagedPreview } from '../csv/preview/useCsvPagedPreview'

const stat = vi.hoisted(() => vi.fn())
vi.mock('@/runtime/files/reads/runtime-file-range-client', () => ({
  statRuntimeReadTarget: stat
}))
vi.mock('../csv/preview/worker/csv-preview-worker-client', () => ({
  CsvPreviewWorkerClient: class {
    close(): void {}
  }
}))

const buildIndex = vi
  .spyOn(CsvPagedPreview.prototype, 'buildIndex')
  .mockResolvedValue({ pages: [], rowCount: 0, columnCount: 0 })
const unchanged = { size: 2_000_000, mtime: 1000, ctime: 1000, isDirectory: false }

describe('CSV preview reload', () => {
  let contents: Record<string, FileContent>
  let load: (options?: { wakeWslDistro?: boolean }) => Promise<void>

  const shownPreview = (): CsvFilePreview => {
    const preview = contents.tab?.csvPreview
    if (!preview) {
      throw new Error('expected a CSV preview')
    }
    return preview
  }

  beforeEach(() => {
    contents = {}
    const { result } = renderHook(() =>
      useEditorPanelFileContentLoader({
        fileLoadRetryAttemptsRef: { current: {} },
        fileReadGenerationCounterRef: { current: 0 },
        fileReadGenerationRef: { current: {} },
        openFilesRef: { current: [] },
        outstandingFileReadsRef: { current: {} },
        setFileContents: (update) => {
          contents = typeof update === 'function' ? update(contents) : update
        }
      })
    )
    load = (options) =>
      result.current('/repo/big.csv', 'tab', undefined, undefined, { ...options, force: true })
    stat.mockResolvedValue(unchanged)
    buildIndex.mockClear()
  })

  const renderViewer = () => {
    const viewer = renderHook(({ file }) => useCsvPagedPreview(file, ','), {
      initialProps: { file: shownPreview() }
    })
    return {
      rerender: () => viewer.rerender({ file: shownPreview() }),
      indexed: () => waitFor(() => expect(viewer.result.current.index).not.toBeNull()),
      failed: () => waitFor(() => expect(viewer.result.current.error).not.toBeNull())
    }
  }

  it('keeps the preview object and its index across reloads of an unchanged snapshot', async () => {
    await load({ wakeWslDistro: true })
    const first = shownPreview()
    const viewer = renderViewer()
    await viewer.indexed()
    for (let reload = 0; reload < 3; reload++) {
      await load()
      viewer.rerender()
    }
    await viewer.indexed()
    expect(shownPreview()).toBe(first)
    expect(buildIndex).toHaveBeenCalledTimes(1)
  })

  it('rebuilds a failed preview on reload of an unchanged snapshot', async () => {
    buildIndex.mockRejectedValueOnce(new Error('range read failed'))
    await load()
    const first = shownPreview()
    const viewer = renderViewer()
    await viewer.failed()
    await load()
    viewer.rerender()
    await viewer.indexed()
    expect(shownPreview()).not.toBe(first)
    expect(buildIndex).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['mtime', { ...unchanged, mtime: 2000 }],
    ['ctime only', { ...unchanged, ctime: 2000 }]
  ])('replaces the preview and re-indexes when %s changes', async (_label, changed) => {
    await load()
    const first = shownPreview()
    const viewer = renderViewer()
    await viewer.indexed()
    stat.mockResolvedValue(changed)
    await load()
    viewer.rerender()
    await viewer.indexed()
    expect(shownPreview()).not.toBe(first)
    expect(shownPreview().snapshot).toEqual(changed)
    expect(buildIndex).toHaveBeenCalledTimes(2)
  })
})
