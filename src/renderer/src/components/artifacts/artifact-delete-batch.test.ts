import { describe, expect, it } from 'vitest'
import type { ArtifactListItem } from '../../../../shared/artifacts/artifacts'
import {
  artifactDeleteNeedsConfirm,
  deleteArtifactBatch,
  reserveArtifactDelete,
  runReservedArtifactDelete,
  uniqueArtifactsBySlug,
  type ArtifactDeleteLock,
  type ArtifactDeleteOutcome
} from './artifact-delete-batch'

function item(slug: string): ArtifactListItem {
  return {
    shareUrl: `https://example.com/a/${slug}`,
    artifact: {
      version: 1,
      slug,
      title: `Sample ${slug}`,
      originalFileName: null,
      sourceContentType: 'text/markdown',
      renderedContentType: 'text/html',
      createdAt: '2026-06-01T00:00:00.000Z',
      updatedAt: '2026-06-01T00:00:00.000Z',
      expiresAt: '2026-07-01T00:00:00.000Z',
      byteSize: 1,
      deletedAt: null
    }
  }
}

/** The hook's wiring around the real batch code: reserve, dedupe, run under the reservation. */
function deleter(outcomes: Record<string, ArtifactDeleteOutcome> = {}) {
  const lock: ArtifactDeleteLock = { current: null }
  // Every send in order, so a duplicate send shows up as a second entry.
  const sent: string[] = []
  const invoke = async (items: readonly ArtifactListItem[]) => {
    const token = reserveArtifactDelete(lock)
    if (!token) {
      return null
    }
    return runReservedArtifactDelete(
      lock,
      token,
      () =>
        deleteArtifactBatch(uniqueArtifactsBySlug(items), {
          deleteOne: async (slug) => {
            sent.push(slug)
            await Promise.resolve()
            return outcomes[slug] ?? 'deleted'
          },
          isCurrent: () => true,
          onSettled: () => {}
        }),
      () => {}
    )
  }
  return { lock, sent, invoke }
}

describe('artifact delete batch', () => {
  it('sends each slug once when Delete is invoked twice before the first settles', async () => {
    const { lock, sent, invoke } = deleter()
    const [first, second] = await Promise.all([
      invoke([item('A'), item('B'), item('A')]),
      invoke([item('A'), item('B')])
    ])
    expect(sent).toEqual(['A', 'B'])
    expect(first).toEqual({ deletedCount: 2, failed: null })
    expect(second).toBeNull()
    // Released once settled, so the next Delete runs.
    expect(lock.current).toBeNull()
  })

  it('never frees a reservation that a later operation now holds', async () => {
    const lock: ArtifactDeleteLock = { current: null }
    const stale = reserveArtifactDelete(lock) ?? Symbol('not reserved')
    expect(lock.current).toBe(stale)
    expect(reserveArtifactDelete(lock)).toBeNull()
    const current = Symbol('later')
    lock.current = current
    await runReservedArtifactDelete(
      lock,
      stale,
      async () => {},
      () => {}
    )
    expect(lock.current).toBe(current)
  })

  it('stops at the first failure and reports how many rows were never tried', async () => {
    const { sent, invoke } = deleter({ B: 'failed' })
    const outcome = await invoke([item('A'), item('B'), item('C'), item('D')])
    expect(sent).toEqual(['A', 'B'])
    expect(outcome?.deletedCount).toBe(1)
    expect(outcome?.failed?.item.artifact.slug).toBe('B')
    expect(outcome?.failed?.untried).toBe(2)
  })

  it('stops quietly once the account that started the batch is no longer current', async () => {
    const sent: string[] = []
    let current = true
    const outcome = await deleteArtifactBatch([item('A'), item('B')], {
      deleteOne: async (slug) => {
        sent.push(slug)
        current = false
        return 'deleted'
      },
      isCurrent: () => current,
      onSettled: () => {}
    })
    expect(sent).toEqual(['A'])
    expect(outcome).toEqual({ deletedCount: 1, failed: null })
  })

  it('always confirms two or more rows, even with the single-artifact confirm skipped', () => {
    expect(artifactDeleteNeedsConfirm(2, true)).toBe(true)
    expect(artifactDeleteNeedsConfirm(1, true)).toBe(false)
    expect(artifactDeleteNeedsConfirm(1, false)).toBe(true)
  })
})
