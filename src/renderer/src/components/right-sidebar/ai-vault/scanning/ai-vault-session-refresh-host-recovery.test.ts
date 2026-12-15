// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
    associations: { getSnapshot: () => 'associations', subscribe: () => () => {} }
  }
})

vi.mock('@/store/index', () => ({
  useAppStore: Object.assign(
    (select: (s: typeof harness.store) => unknown) => select(harness.store),
    { getState: () => harness.store }
  )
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
vi.mock('./ai-vault-association-observation', () => ({
  useAiVaultAssociationObservation: () => harness.associations
}))
vi.mock('./use-ai-vault-partial-sessions', () => ({ useAiVaultPartialSessions: () => {} }))
vi.mock('./ai-vault-new-session-rescan', () => ({ useAiVaultNewSessionRescan: () => {} }))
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

  it('tags the contact-regained rescan as automatic, never the panel’s own list', async () => {
    renderRefresh()
    await answerScan(hostIssueResult())
    regainContact()
    // Main sends a background list to the host as a poll, which never wakes it.
    expect(
      vi.mocked(refreshAiVaultSessionList).mock.calls.map(([, options]) => options.background)
    ).toEqual([undefined, true])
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
