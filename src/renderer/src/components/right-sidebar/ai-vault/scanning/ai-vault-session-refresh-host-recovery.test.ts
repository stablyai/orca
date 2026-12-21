// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emitWorkspaceCleanupRunFinishedWindowEvent } from '@/components/workspace-cleanup/events/workspace-cleanup-run-finished-window-event'
import { aiVaultSessionAt } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-test-fixture'
import type { AiVaultListResult } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  ALL_EXECUTION_HOSTS_SCOPE,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostScope
} from '../../../../../../shared/execution-host/execution-host'
import type { AiVaultSessionListRequest } from './ai-vault-session-list-request'
import { useAiVaultSessionRefresh } from './ai-vault-session-refresh'

const harness = vi.hoisted(() => {
  const pendingScans: ((result: AiVaultListResult) => void)[] = []
  return {
    contactEpoch: 0,
    contactListeners: new Set<() => void>(),
    cache: new Map<string, AiVaultListResult>(),
    pendingScans,
    store: { sshConnectedGeneration: 0, runtimeEnvironments: [{ id: 'wsl:x' }] },
    /** Hosts whose workspace has focus during a click or key. */
    gestureFor: new Set<string>(),
    associations: { getSnapshot: () => 'associations', subscribe: () => () => {} }
  }
})

vi.mock('@/store/index', async () => ({
  useAppStore: (await import('zustand')).create(() => harness.store)
}))
// Stands in for the contact owner: marks move only when this client regains contact.
vi.mock('@/runtime/hosts/connections/runtime-host-contact-regained', () => {
  const readRuntimeHostContact = () => ({ marks: String(harness.contactEpoch), wslReady: false })
  return {
    readRuntimeHostContact,
    runtimeHostContactRegainedSince: (contact: { marks: string }) =>
      contact.marks !== readRuntimeHostContact().marks,
    subscribeRuntimeHostContactRegained: (_environmentId: string, listener: () => void) => {
      harness.contactListeners.add(listener)
      return () => harness.contactListeners.delete(listener)
    }
  }
})
vi.mock('@/runtime/rpc/calls/runtime-rpc-background-read', () => ({
  hasRecentUserGestureFor: (environmentId: string) => harness.gestureFor.has(environmentId)
}))
vi.mock('./ai-vault-association-observation', () => ({
  useAiVaultAssociationObservation: () => harness.associations
}))
vi.mock('./use-ai-vault-partial-sessions', () => ({ useAiVaultPartialSessions: () => {} }))
vi.mock('./ai-vault-saved-session-lists', () => ({ saveAiVaultSessionList: async () => {} }))
vi.mock('./ai-vault-session-publication-gate', () => ({
  AiVaultSessionPublicationGate: class {
    publish(result: AiVaultListResult, apply: (published: AiVaultListResult) => void): void {
      apply(result)
    }
    showUntilPublished(): void {}
    cancel(): void {}
  }
}))
vi.mock('./ai-vault-session-list-request', () => {
  const cacheKey = (request: AiVaultSessionListRequest) =>
    `${request.executionHostScope}\n${request.sessionLimit}`
  return {
    readCachedAiVaultSessionList: (request: AiVaultSessionListRequest) =>
      harness.cache.get(cacheKey(request)) ?? null,
    readLastAiVaultSessionList: async () => null,
    cacheAiVaultSessionList: (request: AiVaultSessionListRequest, result: AiVaultListResult) =>
      harness.cache.set(cacheKey(request), result),
    refreshAiVaultSessionList: vi.fn(
      () =>
        new Promise<AiVaultListResult>((resolve) => {
          harness.pendingScans.push(resolve)
        })
    )
  }
})

const { refreshAiVaultSessionList } = await import('./ai-vault-session-list-request')
const { useAiVaultExecutionHostScope } = await import('../scope/ai-vault-host-scope')
const { resetAiVaultHostScopeChoiceForTests } = await import('../scope/ai-vault-host-scope-choice')
const WSL_X = 'wsl:x'

function regainContact(): void {
  act(() => {
    harness.contactEpoch += 1
    ;[...harness.contactListeners].forEach((listener) => listener())
  })
}

// The shape scanRuntimeAiVaultSessions resolves with when a runtime host cannot be reached.
function hostIssueResult(): AiVaultListResult {
  return {
    sessions: [],
    issues: [
      {
        executionHostId: toRuntimeExecutionHostId(WSL_X),
        agent: 'codex',
        kind: 'host',
        path: WSL_X,
        message: "This WSL host isn't answering; connect it again in Settings."
      }
    ],
    scannedAt: '2026-01-01T00:00:00.000Z'
  }
}

async function answerScan(result: AiVaultListResult): Promise<void> {
  const resolve = harness.pendingScans.shift()
  expect(resolve).toBeDefined()
  await act(async () => {
    resolve?.(result)
  })
}

function renderRefresh(scope: ExecutionHostScope = ALL_EXECUTION_HOSTS_SCOPE) {
  return renderHook(
    (props: { scope: ExecutionHostScope }) => useAiVaultSessionRefresh([], props.scope, 250),
    { initialProps: { scope } }
  )
}

const scanCount = () => vi.mocked(refreshAiVaultSessionList).mock.calls.length

beforeEach(() => {
  harness.contactEpoch = 0
  harness.gestureFor.clear()
  resetAiVaultHostScopeChoiceForTests()
  harness.store.runtimeEnvironments = [{ id: WSL_X }]
  harness.contactListeners.clear()
  harness.cache.clear()
  harness.pendingScans = []
  vi.mocked(refreshAiVaultSessionList).mockClear()
  vi.stubGlobal('api', { aiVault: { cancelListSessions: async () => {} } })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('useAiVaultSessionRefresh runtime host recovery', () => {
  it('rescans once when contact is regained after the issue publishes', async () => {
    renderRefresh()
    await answerScan(hostIssueResult())
    expect(scanCount()).toBe(1)

    regainContact()
    expect(scanCount()).toBe(2)
    // The rescan was requested after the regain, so its identical failure is not retried.
    await answerScan(hostIssueResult())

    expect(scanCount()).toBe(2)
    expect(harness.contactListeners.size).toBe(1)
  })

  it('rescans once when contact is regained with a host the catalog did not list at request time', async () => {
    harness.store.runtimeEnvironments = []
    renderRefresh()
    await answerScan(hostIssueResult())
    expect(scanCount()).toBe(1)

    regainContact()
    expect(scanCount()).toBe(2)
    await answerScan(hostIssueResult())

    expect(scanCount()).toBe(2)
  })

  it('rescans once when contact is regained mid-scan before the issue publishes', async () => {
    renderRefresh()
    regainContact()
    expect(scanCount()).toBe(1)

    await answerScan(hostIssueResult())
    expect(scanCount()).toBe(2)
    await answerScan(hostIssueResult())

    expect(scanCount()).toBe(2)
  })

  it('does not rescan a host that keeps failing with unchanged contact marks', async () => {
    const { rerender } = renderRefresh()
    await answerScan(hostIssueResult())
    rerender({ scope: LOCAL_EXECUTION_HOST_ID })
    await answerScan({ sessions: [], issues: [], scannedAt: '2026-01-01T00:00:00.000Z' })
    rerender({ scope: ALL_EXECUTION_HOSTS_SCOPE })
    await answerScan(hostIssueResult())

    expect(scanCount()).toBe(3)
  })

  it('does not rescan when the panel mounts on a cached issue', async () => {
    harness.cache.set(`${ALL_EXECUTION_HOSTS_SCOPE}\n250`, hostIssueResult())
    const { result } = renderRefresh()
    expect(result.current.scanResult?.issues).toHaveLength(1)
    expect(harness.contactListeners.size).toBe(0)

    await answerScan(hostIssueResult())

    expect(scanCount()).toBe(1)
  })
})

// A list nobody asked for goes to the host as a poll, which never wakes an idle-stopped host.
describe('useAiVaultSessionRefresh wake intent', () => {
  const WSL_SCOPE = toRuntimeExecutionHostId(WSL_X)
  const OTHER_SCOPE = toRuntimeExecutionHostId('wsl:y')
  const sent = () => vi.mocked(refreshAiVaultSessionList).mock.calls.map(([, options]) => options)
  const asPoll = (poll: boolean) => ({ force: false, poll, requestToken: expect.any(String) })

  function renderWithHostMenu() {
    return renderHook(() => {
      const host = useAiVaultExecutionHostScope({
        activeWorktreeId: null,
        resumeTargetState: {
          folderWorkspaces: [],
          projectGroups: [],
          repos: [],
          worktreesByRepo: {}
        },
        availableExecutionHostScopes: [WSL_SCOPE, OTHER_SCOPE]
      })
      useAiVaultSessionRefresh([], host.executionHostScope, 250)
      return host
    })
  }

  it('lists a scope that followed the workspace, with no gesture, as a poll', async () => {
    const { rerender } = renderRefresh(WSL_SCOPE)
    await answerScan(hostIssueResult())
    // Navigation moves the panel to another workspace's host.
    rerender({ scope: OTHER_SCOPE })
    await answerScan(hostIssueResult())
    expect(sent()).toEqual([asPoll(true), asPoll(true)])
  })

  it('lists the host for a person who opened the panel on its workspace', async () => {
    harness.gestureFor.add(WSL_X)
    renderRefresh(WSL_SCOPE)
    await answerScan(hostIssueResult())
    expect(sent()).toEqual([asPoll(false)])
  })

  it('lists a host picked in the host menu as the person’s, not a poll', async () => {
    const { result } = renderWithHostMenu()
    await answerScan(hostIssueResult())
    act(() => result.current.onExecutionHostScopeChange(WSL_SCOPE))
    await answerScan(hostIssueResult())
    expect(sent()).toEqual([asPoll(true), asPoll(false)])
  })

  it('keeps a person’s refresh queued behind a poll theirs, even with a cached answer', async () => {
    harness.cache.set(`${OTHER_SCOPE}\n250`, hostIssueResult())
    const { result } = renderWithHostMenu()
    // The panel's own entry list is a poll, and still in flight when the person picks a host.
    act(() => result.current.onExecutionHostScopeChange(OTHER_SCOPE))
    await answerScan(hostIssueResult())
    await answerScan(hostIssueResult())
    expect(sent()).toEqual([asPoll(true), asPoll(false)])
  })

  it('lists for the Refresh button as the person’s, never a poll', async () => {
    const { result } = renderRefresh(WSL_SCOPE)
    await answerScan(hostIssueResult())
    await act(async () => {
      void result.current.refresh({ force: true })
    })
    await answerScan(hostIssueResult())
    expect(sent()).toEqual([asPoll(true), { ...asPoll(false), force: true }])
  })

  it('sends the contact-regained rescan as a poll', async () => {
    harness.gestureFor.add(WSL_X)
    renderRefresh(WSL_SCOPE)
    await answerScan(hostIssueResult())
    regainContact()
    expect(sent()).toEqual([asPoll(false), asPoll(true)])
  })
})

it('hides the sidebar on a paired delete until a post-delete scan publishes', async () => {
  let deleted: ((reason?: 'already-absent') => void) | undefined
  const onLocalSessionDeleted = (listener: (reason?: 'already-absent') => void) => {
    deleted = listener
    return () => {
      deleted = undefined
    }
  }
  vi.stubGlobal('api', { aiVault: { onLocalSessionDeleted, cancelListSessions: async () => {} } })
  const view = renderHook(() =>
    useAiVaultSessionRefresh([], LOCAL_EXECUTION_HOST_ID, 250, false, 'transient-local')
  )
  const result = { ...hostIssueResult(), issues: [] }
  await answerScan(result)
  expect(view.result.current.scanResult).not.toBeNull()
  // An absent retry can refresh the data, but it must not hide unrelated rows.
  act(() => deleted?.('already-absent'))
  expect(view.result.current.scanResult).not.toBeNull()
  await answerScan(result)
  act(() => deleted?.('already-absent'))
  expect(harness.pendingScans).toHaveLength(0)
  act(() => {
    void view.result.current.refresh()
  })
  act(() => deleted?.())
  expect(view.result.current.scanResult).toBeNull()
  await answerScan(result)
  expect(view.result.current.scanResult).toBeNull()
  await answerScan(result)
  expect(view.result.current.scanResult).not.toBeNull()
  view.unmount()
  expect(deleted).toBeUndefined()
})

it.each([null, WSL_X])(
  'reconciles History when an absence-only cleanup on %s races an older scan',
  async (environmentId) => {
    const view = renderRefresh()
    const stale = aiVaultSessionAt('/gone')
    const kept = aiVaultSessionAt('/kept')
    const initial = { ...hostIssueResult(), sessions: [stale, kept], issues: [] }
    await answerScan(initial)
    const run = {
      id: 'gone',
      trigger: 'run-now' as const,
      startedAt: 1,
      finishedAt: 2,
      counts: { removed: 0, archived: 0, kept: 0, failed: 0 },
      freedBytes: 0,
      chatHistory: { deleted: 0, failed: 0, freedBytes: 0 }
    }
    act(() => emitWorkspaceCleanupRunFinishedWindowEvent({ environmentId: null, run }))
    expect(harness.pendingScans).toHaveLength(0)
    act(() => {
      void view.result.current.refresh()
      emitWorkspaceCleanupRunFinishedWindowEvent({
        environmentId,
        run: { ...run, chatHistory: { ...run.chatHistory, alreadyAbsent: 1 } }
      })
    })
    expect(view.result.current.scanResult).not.toBeNull()
    await answerScan(initial)
    expect(view.result.current.sessions).toEqual([stale, kept])
    await answerScan({ ...initial, sessions: [kept] })
    expect(view.result.current.sessions).toEqual([kept])
    expect(harness.pendingScans).toHaveLength(0)
  }
)

it('keeps a pre-cleanup snapshot hidden through a late result and a cancelled rescan', async () => {
  const view = renderHook(() =>
    useAiVaultSessionRefresh([], LOCAL_EXECUTION_HOST_ID, 250, false, 'transient-local')
  )
  const result = { ...hostIssueResult(), issues: [] }
  await answerScan(result)
  expect(view.result.current.scanResult).not.toBeNull()
  act(() => {
    void view.result.current.refresh()
    emitWorkspaceCleanupRunFinishedWindowEvent({
      environmentId: null,
      run: {
        id: 'cleanup',
        trigger: 'run-now',
        startedAt: 1,
        finishedAt: 2,
        counts: { removed: 1, archived: 0, kept: 0, failed: 0 },
        freedBytes: 10,
        chatHistory: { deleted: 1, failed: 0, freedBytes: 10 }
      }
    })
  })
  expect(view.result.current.scanResult).toBeNull()
  await answerScan(result)
  expect(view.result.current.scanResult).toBeNull()
  await answerScan({ ...result, cancelled: true })
  expect(view.result.current.scanResult).toBeNull()
  act(() => {
    void view.result.current.refresh()
  })
  await answerScan(result)
  expect(view.result.current.scanResult).not.toBeNull()
})
