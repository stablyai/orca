import { describe, expect, it, vi } from 'vitest'
import type { IssueInfo, PRInfo } from '#shared/github/pull-requests/pull-request-types'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import { noteMainRecordedPREntry } from '../../github/pull-requests/refresh/main-recorded-pr-entries'
import type { Store } from '../../persistence/loading-store/store'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { registerSharedSettingsHandlers } from './shared-settings-handlers'

type GitHubCache = PersistedState['githubCache']

function issue(number: number, title: string): IssueInfo {
  return {
    number,
    title,
    state: 'open',
    url: `https://github.com/o/r/issues/${number}`,
    labels: []
  }
}

function pr(number: number, title: string): PRInfo {
  return {
    number,
    title,
    state: 'open',
    url: `https://github.com/o/r/pull/${number}`,
    checksStatus: 'success',
    updatedAt: '2027-01-01T00:00:00Z',
    mergeable: 'MERGEABLE'
  }
}

function setup(seed: GitHubCache) {
  let cache = seed
  const store = {
    getGitHubCache: () => cache,
    setGitHubCache: vi.fn((next: GitHubCache) => {
      cache = next
    })
  }
  const handlers = new Map<string, (event: unknown, args?: unknown) => unknown>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: registration only calls handle, and the cache handlers only read sender.id.
  const registrar = {
    handle: (channel: string, listener: (event: unknown, args?: unknown) => unknown) => {
      handlers.set(channel, listener)
    }
  } as unknown as IpcHandleRegistrar
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the cache handlers only use these two store methods.
  registerSharedSettingsHandlers(store as unknown as Store, registrar, {
    registryRoot: () => '/tmp/orca-cache-handler-test'
  })
  const invoke = (channel: string, senderId: number, args?: unknown): unknown => {
    const handler = handlers.get(channel)
    if (!handler) {
      throw new Error(`missing handler ${channel}`)
    }
    return handler({ sender: { id: senderId } }, args)
  }
  return { store, invoke, current: () => cache }
}

describe('cache handlers', () => {
  it('does not let a stale window overwrite newer issue entries or drop unrelated entries', () => {
    const seed: GitHubCache = {
      pr: {},
      issue: { 'o/r#1': { data: issue(1, 'old'), fetchedAt: 1 } }
    }
    const { invoke, current } = setup(seed)
    expect(invoke('cache:getGitHub', 1)).toEqual(seed)
    expect(invoke('cache:getGitHub', 2)).toEqual(seed)

    invoke('cache:setGitHub', 1, {
      cache: {
        pr: { 'o/r#7': { data: pr(7, 'Window A PR'), fetchedAt: 10 } },
        issue: {
          'o/r#1': { data: issue(1, 'Fresh'), fetchedAt: 10 },
          'o/r#2': { data: issue(2, 'Window A issue'), fetchedAt: 10 }
        }
      }
    })
    invoke('cache:setGitHub', 2, {
      cache: {
        pr: {},
        issue: {
          'o/r#1': { data: issue(1, 'old'), fetchedAt: 1 },
          'o/r#3': { data: issue(3, 'Window B issue'), fetchedAt: 11 }
        }
      }
    })

    expect(current().issue['o/r#1'].data?.title).toBe('Fresh')
    expect(current().issue['o/r#2'].data?.title).toBe('Window A issue')
    expect(current().issue['o/r#3'].data?.title).toBe('Window B issue')
    expect(current().pr['o/r#7'].data?.title).toBe('Window A PR')
  })

  it('keeps a main-recorded PR entry against an equal-timestamp renderer overwrite', () => {
    const seed: GitHubCache = { pr: {}, issue: {} }
    const { store, invoke, current } = setup(seed)
    invoke('cache:getGitHub', 1)

    const recordedAt = 50
    store.setGitHubCache({
      pr: { 'o/r#4': { data: pr(4, 'Main recorded'), fetchedAt: recordedAt } },
      issue: {}
    })
    noteMainRecordedPREntry(store, 'o/r#4', recordedAt)
    invoke('cache:setGitHub', 1, {
      cache: {
        pr: { 'o/r#4': { data: pr(4, 'Renderer copy at same timestamp'), fetchedAt: recordedAt } },
        issue: {}
      }
    })

    expect(current().pr['o/r#4'].data?.title).toBe('Main recorded')
  })
})
