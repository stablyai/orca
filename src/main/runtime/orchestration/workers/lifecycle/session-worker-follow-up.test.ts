import { expect, it, vi } from 'vitest'

const answers: unknown[] = []
const caches: unknown[] = []
vi.mock('../reports/report-follow-up-action', () => ({
  reportFollowUpAction: (_db: unknown, _dispatchId: string, cache: unknown) => {
    caches.push(cache)
    const next = answers.shift()
    if (next instanceof Error) {
      throw next
    }
    return next
  }
}))

const { followUpOf } = await import('./session-worker-liveness')

it('keeps an unreadable follow-up plan apart from a proven refusal', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked plan read never touches it.
  const db = {} as never
  const cache = new Map()
  answers.push(
    { kind: 'send', dispatchId: 'ctx_1', active: false },
    { kind: 'worker_start' },
    { kind: 'send', dispatchId: 'ctx_2', active: true },
    undefined,
    new Error('lineage unreadable')
  )
  expect(followUpOf(db, 'ctx_1', cache)).toBe('available')
  expect(followUpOf(db, 'ctx_1', cache)).toBe('refused')
  expect(followUpOf(db, 'ctx_1', cache)).toBe('refused')
  expect(followUpOf(db, 'ctx_1', cache)).toBe('unknown')
  expect(followUpOf(db, 'ctx_1', cache)).toBe('unknown')
  expect(followUpOf(null, 'ctx_1', cache)).toBe('unknown')
  expect(followUpOf(db, undefined, cache)).toBe('unknown')
  // Every read in a pass shares one lineage cache.
  expect(new Set(caches)).toEqual(new Set([cache]))
})
