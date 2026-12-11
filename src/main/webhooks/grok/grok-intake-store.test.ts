import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { GrokIntakeStore } from './grok-intake-store'

it('uses a durable request ID across both event kinds and keeps the newest usage reading', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-grok-intake-'))
  const first = new GrokIntakeStore(dir)
  const reopened = new GrokIntakeStore(dir)
  try {
    const usage = {
      kind: 'grok_usage_update',
      request_id: 'latest',
      used_percent: 0,
      reset_at: '2026-12-18T10:00:00+09:00',
      updated_at: '2026-12-12T10:00:00.0002+09:00'
    }
    expect(first.usage()).toBeNull()
    expect(first.accept({ ...usage, updated_at: '2026-02-29T10:00:00+09:00' })).toBe(false)
    expect(first.accept(usage)).toBe(true)
    first.close()

    const draft = {
      kind: 'plan_draft_create',
      request_id: 'latest',
      title: 'Draft',
      summary: 'Summary',
      details: 'Details',
      priority: 0,
      status: 'approved'
    }
    expect(reopened.accept(draft)).toBe(true)
    expect(reopened.drafts()).toEqual({ drafts: [], nextCursor: null })

    expect(reopened.accept({ ...draft, request_id: 'draft' })).toBe(true)
    expect(reopened.accept({ ...draft, request_id: 'draft', title: 'Replacement' })).toBe(true)
    expect(reopened.drafts()).toEqual({
      drafts: [
        {
          request_id: 'draft',
          title: 'Draft',
          summary: 'Summary',
          details: 'Details',
          priority: 0,
          status: 'pending_owner_approval'
        }
      ],
      nextCursor: null
    })

    expect(
      reopened.accept({
        ...usage,
        request_id: 'old',
        used_percent: 100,
        updated_at: '2026-12-12T10:00:00.0001+09:00'
      })
    ).toBe(true)
    expect(reopened.usage()).toEqual({
      used_percent: 0,
      reset_at: '2026-12-18T10:00:00+09:00',
      updated_at: '2026-12-12T10:00:00.0002+09:00'
    })
  } finally {
    first.close()
    reopened.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
