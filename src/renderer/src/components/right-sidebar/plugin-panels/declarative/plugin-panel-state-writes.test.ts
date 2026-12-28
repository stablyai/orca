import { describe, expect, it } from 'vitest'
import { createPanelStateWrites } from './plugin-panel-state-writes'

describe('panel state recovery', () => {
  it('recovers the latest unsaved values in their original scopes after a refused write', async () => {
    const stored = new Map<string, unknown>()
    let writable = false
    const writes = createPanelStateWrites(
      'session',
      async ({ workspace, entries }) => {
        if (!writable) {
          return { ok: false, error: 'unreadable' }
        }
        for (const entry of entries) {
          stored.set(
            entry.scope === 'plugin' ? entry.key : `${workspace}/${entry.key}`,
            entry.value
          )
        }
        return { ok: true }
      },
      () => {}
    )
    const draft = { scope: 'workspace', key: 'draft', version: 1, value: 'first' } as const
    await writes.save('a', [draft, { ...draft, scope: 'plugin', value: 'old' }])
    expect(writes.failed).toBe(true)
    await writes.retry()
    expect(writes.failed).toBe(true)
    await writes.save('a', [{ ...draft, value: 'latest' }])
    writable = true
    await writes.save('b', [
      { ...draft, value: 'other' },
      { ...draft, scope: 'plugin', value: 'new' }
    ])
    expect(writes.failed).toBe(true)
    await writes.retry()
    expect(writes.failed).toBe(false)
    expect(Object.fromEntries(stored)).toEqual({
      'a/draft': 'latest',
      'b/draft': 'other',
      draft: 'new'
    })
  })

  it('ignores a late rejection after a newer edit has already been saved', async () => {
    const first = Promise.withResolvers<never>()
    const writes = createPanelStateWrites(
      'session',
      async ({ entries }) => (entries[0].value === 'old' ? first.promise : { ok: true }),
      () => {}
    )
    const entry = { scope: 'plugin', key: 'draft', version: 1, value: 'old' } as const
    const pending = writes.save(null, [entry])
    await writes.save(null, [{ ...entry, value: 'new' }])
    first.reject(new Error('connection lost'))
    await pending
    expect(writes.failed).toBe(false)
  })
})
