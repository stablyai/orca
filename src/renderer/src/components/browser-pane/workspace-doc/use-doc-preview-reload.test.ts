// @vitest-environment happy-dom

import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { relayed, released } = vi.hoisted(() => ({
  relayed: new Set<string>(),
  released: new Array<string>()
}))
vi.mock('@/lib/browser/documents/doc-preview-grants', () => ({
  docPreviewReloadRemints: (previewId: string) => relayed.has(previewId),
  releaseDocPreviewGrant: (previewId: string) => released.push(previewId)
}))

const { useDocPreviewReload } = await import('./use-doc-preview-reload')

function clickReload(previewId: string, failed = false): { reloaded: boolean; reminted: number } {
  let reminted = 0
  const reload = vi.fn()
  const { result } = renderHook(() =>
    useDocPreviewReload({
      previewId,
      failed,
      reloadRef: { current: reload },
      setRemintCount: (update) => {
        reminted = typeof update === 'function' ? update(reminted) : update
      }
    })
  )
  result.current.handleReload()
  return { reloaded: reload.mock.calls.length > 0, reminted }
}

afterEach(() => {
  relayed.clear()
  released.length = 0
})

describe('Reload of a document preview', () => {
  it('re-mints the grant of a loaded preview on a relayed WSL host, so the click can wake it', () => {
    relayed.add('relayed')
    expect(clickReload('relayed')).toEqual({ reloaded: false, reminted: 1 })
    expect(released).toEqual(['relayed'])
  })

  it('reloads a loaded preview on another host in place, on the same grant', () => {
    expect(clickReload('local')).toEqual({ reloaded: true, reminted: 0 })
    expect(released).toEqual([])
  })

  it('re-mints a failed preview on any host', () => {
    expect(clickReload('local', true)).toEqual({ reloaded: false, reminted: 1 })
  })
})
