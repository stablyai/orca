import { expect, it, vi } from 'vitest'
import { successResponse } from '../responses/rpc-response'
import { fitsWorktreePageRequestId } from './worktree-catalog-page-wire'
import { WorktreeCatalogPageStore, type WorktreePageOwner } from './worktree-catalog-pages'

const owner: WorktreePageOwner = {
  deviceId: 'device',
  connectionId: 'connection',
  reader: 'host-list'
}
const runtimeId = 'seeded-host'
const requestId = '"'.repeat(63)

function publish(
  store: WorktreeCatalogPageStore,
  rows: readonly unknown[],
  {
    maxBytes = 65_536,
    header = {},
    after = null
  }: {
    maxBytes?: number
    header?: Record<string, unknown>
    after?: string | null
  } = {}
) {
  const release = store.reserveReply(maxBytes)
  try {
    const build = store.beginBuild(owner)
    try {
      return store.publish({
        build,
        rows,
        maxBytes,
        requestId,
        runtimeId,
        afterSnapshotId: after,
        envelope: { ...header, enumerated: rows.length, totalCount: rows.length, truncated: false }
      })
    } finally {
      store.endBuild(build)
    }
  } finally {
    release()
  }
}

it('releases rejected builds and refuses the first-row/header boundary', () => {
  const store = new WorktreeCatalogPageStore()
  const rows = Array.from({ length: 34 }, () => ({ body: 'x'.repeat(1024 * 1024) }))
  try {
    expect(() => publish(store, rows, { maxBytes: 2 * 1024 * 1024 })).toThrow(
      expect.objectContaining({ code: 'page_catalog_too_large' })
    )
    expect(() =>
      publish(store, [{ body: 'x'.repeat(6000) }], {
        header: { body: 'x'.repeat(60_000) }
      })
    ).toThrow(
      expect.objectContaining({ code: 'page_row_too_large', data: { index: 0, maxBytes: 65_536 } })
    )
    expect(publish(store, [{ id: 1 }])).toMatchObject({
      worktrees: [{ id: 1 }],
      page: { done: true }
    })
  } finally {
    store.dispose()
  }
})

it('expires cursor bytes and delta history together while preserving exact escaped-ID wire bounds', async () => {
  vi.useFakeTimers()
  const store = new WorktreeCatalogPageStore()
  try {
    const rows = [
      { key: 1, text: 'x'.repeat(37_000) },
      { key: 2, text: 'y'.repeat(37_000) }
    ]
    const first = publish(store, rows)
    if (!('cursor' in first.page) || typeof first.snapshotId !== 'string') {
      throw new Error('catalog must cross the first page')
    }
    const { cursor, offset } = first.page
    expect(fitsWorktreePageRequestId(requestId)).toBe(true)
    expect(fitsWorktreePageRequestId(`${requestId}"`)).toBe(false)
    expect(
      Buffer.byteLength(JSON.stringify(successResponse(requestId, { runtimeId }, first)))
    ).toBeLessThanOrEqual(65_536)
    const continueAtFirst = () => {
      let release: (() => void) | undefined
      try {
        return store.continue({
          ...owner,
          requestId,
          runtimeId,
          cursor,
          offset,
          holdReply: (onSent) => {
            release = onSent
          }
        })
      } finally {
        release?.()
      }
    }
    expect(continueAtFirst().worktreesPage).toEqual([rows[1]])
    await vi.advanceTimersByTimeAsync(30_001)
    expect(continueAtFirst).toThrow(expect.objectContaining({ code: 'page_cursor_expired' }))
    const surviving = publish(store, [rows[0]], { after: first.snapshotId })
    expect(surviving).toMatchObject({ worktrees: [rows[0]], page: { done: true } })
    expect(surviving).not.toHaveProperty('rowsFromBase')
  } finally {
    store.dispose()
    vi.useRealTimers()
  }
})
