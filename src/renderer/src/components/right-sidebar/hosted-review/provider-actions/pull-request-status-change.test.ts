import { describe, expect, it, vi } from 'vitest'
import {
  pullRequestHeaderStatusItems,
  pullRequestStatusMenuItems,
  pullRequestStatusMenuTarget,
  runPullRequestStatusChange
} from './pull-request-status-change'

function harness(write: () => Promise<{ ok: true } | { ok: false; error: string }>, read = true) {
  const events: string[] = []
  const deps = {
    target: 'closed' as const,
    write: vi.fn(async () => (events.push('write'), write())),
    refresh: vi.fn(async () => (events.push('refresh'), read)),
    setPending: (next: string | null) => events.push(`pending:${next}`),
    release: () => events.push('release'),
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
    expect(events).toEqual(['pending:closed', 'write', 'refresh', 'pending:null', 'release'])
  })

  it('reverts at once on a refused write, finishes recovery read and release before reporting failure', async () => {
    const { deps, events } = harness(async () => ({ ok: false, error: 'Forbidden' }))
    await expect(runPullRequestStatusChange(deps)).resolves.toBe('write-failed')
    expect(events).toEqual([
      'pending:closed',
      'write',
      'pending:null',
      'refresh',
      'release',
      'write-failed:Forbidden'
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

  it('reports a failed read after release without replaying the write', async () => {
    const { deps, events } = harness(async () => ({ ok: true }), false)
    await expect(runPullRequestStatusChange(deps)).resolves.toBe('read-failed')
    expect(events).toEqual([
      'pending:closed',
      'write',
      'refresh',
      'pending:null',
      'release',
      'read-failed'
    ])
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

  it('drops ready and draft-on-draft for header action menus', () => {
    expect(pullRequestHeaderStatusItems('open', all)).toEqual(['draft', 'close'])
    expect(pullRequestHeaderStatusItems('draft', all)).toEqual(['close'])
    expect(pullRequestHeaderStatusItems('closed', all)).toEqual(['reopen'])
    expect(pullRequestHeaderStatusItems('merged', all)).toEqual([])
    expect(pullRequestHeaderStatusItems('open', 'legacy')).toEqual(['close'])
    expect(pullRequestHeaderStatusItems('draft', 'legacy')).toEqual(['close'])
  })

  it('maps each status menu item to its target state', () => {
    expect(pullRequestStatusMenuTarget('draft')).toBe('draft')
    expect(pullRequestStatusMenuTarget('ready')).toBe('open')
    expect(pullRequestStatusMenuTarget('reopen')).toBe('open')
    expect(pullRequestStatusMenuTarget('close')).toBe('closed')
  })
})

it('keeps the code of a lost answer, so nobody is offered to repeat a change that may be made', async () => {
  const failures: { errorCode?: string }[] = []
  await runPullRequestStatusChange({
    target: 'closed',
    write: () =>
      Promise.reject(
        new Error(
          "Error invoking remote method 'gh:updatePRState': Error: Orca restarted before it could confirm this. It may have been done."
        )
      ),
    refresh: () => Promise.resolve(true),
    setPending: () => {},
    onWriteFailed: (failure) => failures.push(failure),
    onReadFailed: () => {}
  })
  expect(failures).toMatchObject([{ errorCode: 'backend_outcome_unknown' }])
})
