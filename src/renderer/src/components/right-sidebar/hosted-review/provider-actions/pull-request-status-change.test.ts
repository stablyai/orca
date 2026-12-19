import { describe, expect, it, vi } from 'vitest'
import {
  pullRequestHeaderStatusItems,
  pullRequestStatusMenuItems,
  runPullRequestStatusChange
} from './pull-request-status-change'

function harness(write: () => Promise<{ ok: true } | { ok: false; error: string }>, read = true) {
  const events: string[] = []
  const deps = {
    target: 'closed' as const,
    write: vi.fn(async () => {
      events.push('write')
      return write()
    }),
    refresh: vi.fn(async () => {
      events.push('refresh')
      return read
    }),
    setPending: (next: string | null) => events.push(`pending:${next}`),
    onWriteFailed: ({ message }: { message: string | null }) =>
      events.push(`write-failed:${message}`),
    onReadFailed: () => events.push('read-failed')
  }
  return { deps, events }
}

describe('runPullRequestStatusChange', () => {
  it('holds the target until the confirmed read lands', async () => {
    const { deps, events } = harness(async () => ({ ok: true }))
    await expect(runPullRequestStatusChange(deps)).resolves.toBe('confirmed')
    expect(events).toEqual(['pending:closed', 'write', 'refresh', 'pending:null'])
  })

  it('reverts at once on a refused write, still reads, and never writes again by itself', async () => {
    const { deps, events } = harness(async () => ({ ok: false, error: 'Forbidden' }))
    await expect(runPullRequestStatusChange(deps)).resolves.toBe('write-failed')
    expect(events).toEqual([
      'pending:closed',
      'write',
      'pending:null',
      'write-failed:Forbidden',
      'refresh'
    ])
    expect(deps.write).toHaveBeenCalledTimes(1)
  })

  it('treats a thrown write as refused', async () => {
    const { deps, events } = harness(async () => {
      throw new Error('offline')
    })
    await expect(runPullRequestStatusChange(deps)).resolves.toBe('write-failed')
    expect(events).toContain('write-failed:offline')
  })

  it('reports a failed read after a landed write without replaying the write', async () => {
    const { deps, events } = harness(async () => ({ ok: true }), false)
    await expect(runPullRequestStatusChange(deps)).resolves.toBe('read-failed')
    expect(events).toEqual(['pending:closed', 'write', 'refresh', 'pending:null', 'read-failed'])
    expect(deps.write).toHaveBeenCalledTimes(1)
  })
})

describe('pullRequestStatusMenuItems', () => {
  const all = { canClose: true, canReopen: true, canChangeDraft: true }
  it('offers only what the state and access allow', () => {
    expect(pullRequestStatusMenuItems('open', all)).toEqual(['draft', 'ready', 'close'])
    expect(pullRequestStatusMenuItems('closed', all)).toEqual(['reopen'])
    expect(pullRequestStatusMenuItems('merged', all)).toEqual([])
    expect(pullRequestStatusMenuItems('open', { ...all, canChangeDraft: false })).toEqual(['close'])
    expect(pullRequestStatusMenuItems('closed', { ...all, canReopen: false })).toEqual([])
    expect(pullRequestStatusMenuItems('open', null)).toEqual([])
  })

  it('keeps older servers to the writes they already support', () => {
    expect(pullRequestStatusMenuItems('open', 'legacy')).toEqual(['close'])
    expect(pullRequestStatusMenuItems('draft', 'legacy')).toEqual(['draft', 'ready', 'close'])
    expect(pullRequestStatusMenuItems('closed', 'legacy')).toEqual(['reopen'])
  })
})

describe('pullRequestHeaderStatusItems', () => {
  const all = { canClose: true, canReopen: true, canChangeDraft: true }
  it('leaves the current state and the draft primary out of the PR button menus', () => {
    expect(pullRequestHeaderStatusItems('open', all)).toEqual(['draft', 'close'])
    expect(pullRequestHeaderStatusItems('draft', all)).toEqual(['close'])
    expect(pullRequestHeaderStatusItems('closed', all)).toEqual(['reopen'])
    expect(pullRequestHeaderStatusItems('merged', all)).toEqual([])
    expect(pullRequestHeaderStatusItems('open', { ...all, canChangeDraft: false })).toEqual([
      'close'
    ])
    expect(pullRequestHeaderStatusItems('open', 'legacy')).toEqual(['close'])
    expect(pullRequestHeaderStatusItems('draft', 'legacy')).toEqual(['close'])
    expect(pullRequestHeaderStatusItems('open', null)).toEqual([])
  })
})
