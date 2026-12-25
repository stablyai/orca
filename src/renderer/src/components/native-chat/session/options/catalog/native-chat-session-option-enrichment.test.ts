import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionModelCatalogResult } from '../../../../../../../shared/agent-session/agent-session-wire'
import { EXPIRING_AGENT_MODEL_LISTING_TTL_MS } from '../../../../../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { LOCAL_COMMIT_MESSAGE_HOST_KEY } from '../../../../../../../shared/source-control/ai/generation/commit-message-host-key'
import type { RuntimeGitContext } from '@/runtime/source-control/git/runtime-git-client-context'
import {
  startNativeChatCatalogModelDiscovery,
  usesLocalHostModelCatalog
} from './native-chat-session-option-discovery'
import {
  ensureNativeChatModelEnrichment,
  nativeChatModelListKey,
  readNativeChatEnrichedModels,
  resetNativeChatModelEnrichmentForTests,
  subscribeNativeChatEnrichedModels
} from './native-chat-session-option-enrichment'

const mockCallStructuredAgentSession = vi.fn()
const mockDiscoverRuntimeCommitMessageModels = vi.fn()

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: (...args: unknown[]) => mockCallStructuredAgentSession(...args)
}))

vi.mock('@/runtime/source-control/git/runtime-git-model-discovery', () => ({
  discoverRuntimeCommitMessageModels: (...args: unknown[]) =>
    mockDiscoverRuntimeCommitMessageModels(...args)
}))

function localContext(prefs?: RuntimeGitContext['prefs']): RuntimeGitContext {
  return {
    target: { kind: 'local' },
    prefs,
    worktreeId: 'wt-1',
    worktreePath: '/repo'
  }
}

function modelRow(id: string, label: string, isDefault = false) {
  return { id, label, isDefault, efforts: [] }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve()
  }
}

describe('TUI native chat model catalog enrichment', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-11T12:00:00Z'))
    mockCallStructuredAgentSession.mockReset()
    mockDiscoverRuntimeCommitMessageModels.mockReset()
    resetNativeChatModelEnrichmentForTests()
  })

  afterEach(() => {
    resetNativeChatModelEnrichmentForTests()
    vi.useRealTimers()
  })

  it('enriches local Codex via host catalog, re-reads after expiry and on picker demand, and updates live via waitForListing', async () => {
    const context = localContext()
    const updates: string[][] = []
    const unsubscribe = subscribeNativeChatEnrichedModels(
      'codex',
      LOCAL_COMMIT_MESSAGE_HOST_KEY,
      (models) => updates.push(models.map((m) => m.id))
    )

    // Initial load settles with current host catalog.
    mockCallStructuredAgentSession.mockResolvedValueOnce({
      origin: 'probe',
      fetchedAt: Date.now(),
      models: [modelRow('gpt-5.6-sol', 'GPT-5.6 Sol', true)]
    } satisfies AgentSessionModelCatalogResult)

    ensureNativeChatModelEnrichment({
      agent: 'codex',
      hostKey: LOCAL_COMMIT_MESSAGE_HOST_KEY,
      usesHostCatalog: usesLocalHostModelCatalog('codex', context, LOCAL_COMMIT_MESSAGE_HOST_KEY),
      discover: (callbacks) =>
        startNativeChatCatalogModelDiscovery(
          'codex',
          context,
          LOCAL_COMMIT_MESSAGE_HOST_KEY,
          callbacks
        )
    })
    await flushMicrotasks()

    expect(mockCallStructuredAgentSession).toHaveBeenCalledTimes(1)
    expect(mockCallStructuredAgentSession).toHaveBeenLastCalledWith(
      { kind: 'local' },
      'agentSession.modelCatalog',
      { agent: 'codex' }
    )
    expect(updates).toHaveLength(1)
    expect(
      readNativeChatEnrichedModels('codex', LOCAL_COMMIT_MESSAGE_HOST_KEY)?.map((m) => m.id)
    ).toContain('gpt-5.6-sol')

    // Mounting another tab before 15m expiry does not re-read.
    vi.advanceTimersByTime(EXPIRING_AGENT_MODEL_LISTING_TTL_MS - 1)
    ensureNativeChatModelEnrichment({
      agent: 'codex',
      hostKey: LOCAL_COMMIT_MESSAGE_HOST_KEY,
      usesHostCatalog: true,
      discover: (callbacks) =>
        startNativeChatCatalogModelDiscovery(
          'codex',
          context,
          LOCAL_COMMIT_MESSAGE_HOST_KEY,
          callbacks
        )
    })
    await flushMicrotasks()
    expect(mockCallStructuredAgentSession).toHaveBeenCalledTimes(1)

    // After 15m expiry, host returns stale models with listingInProgress: true, then waitForListing delivers new model.
    let resolveWait!: (value: AgentSessionModelCatalogResult) => void
    mockCallStructuredAgentSession
      .mockResolvedValueOnce({
        origin: 'probe',
        fetchedAt: Date.now() - EXPIRING_AGENT_MODEL_LISTING_TTL_MS,
        listingInProgress: true,
        models: [modelRow('gpt-5.6-sol', 'GPT-5.6 Sol', true)]
      } satisfies AgentSessionModelCatalogResult)
      .mockImplementationOnce(
        () =>
          new Promise<AgentSessionModelCatalogResult>((resolve) => {
            resolveWait = resolve
          })
      )

    vi.advanceTimersByTime(1)
    ensureNativeChatModelEnrichment({
      agent: 'codex',
      hostKey: LOCAL_COMMIT_MESSAGE_HOST_KEY,
      usesHostCatalog: true,
      discover: (callbacks) =>
        startNativeChatCatalogModelDiscovery(
          'codex',
          context,
          LOCAL_COMMIT_MESSAGE_HOST_KEY,
          callbacks
        )
    })
    await flushMicrotasks()

    // Unchanged provisional models must not churn listeners; waitForListing: true is now in flight.
    expect(updates).toHaveLength(1)
    expect(mockCallStructuredAgentSession).toHaveBeenCalledTimes(3)
    expect(mockCallStructuredAgentSession).toHaveBeenLastCalledWith(
      { kind: 'local' },
      'agentSession.modelCatalog',
      { agent: 'codex', waitForListing: true }
    )

    // Repeated picker opens while waiting must deduplicate instead of fanning out RPCs.
    for (let i = 0; i < 3; i++) {
      ensureNativeChatModelEnrichment({
        agent: 'codex',
        hostKey: LOCAL_COMMIT_MESSAGE_HOST_KEY,
        usesHostCatalog: true,
        refreshOnDemand: true,
        discover: (callbacks) =>
          startNativeChatCatalogModelDiscovery(
            'codex',
            context,
            LOCAL_COMMIT_MESSAGE_HOST_KEY,
            callbacks
          )
      })
    }
    await flushMicrotasks()
    expect(mockCallStructuredAgentSession).toHaveBeenCalledTimes(3)

    // Fresh listing lands -> subscribers update live with the new model.
    resolveWait({
      origin: 'probe',
      fetchedAt: Date.now(),
      models: [
        modelRow('gpt-5.6-sol', 'GPT-5.6 Sol', true),
        modelRow('gpt-6.2-nova', 'GPT-6.2 Nova')
      ]
    })
    await flushMicrotasks()

    expect(updates).toHaveLength(2)
    expect(updates[1]).toContain('gpt-6.2-nova')
    expect(
      readNativeChatEnrichedModels('codex', LOCAL_COMMIT_MESSAGE_HOST_KEY)?.map((m) => m.id)
    ).toContain('gpt-6.2-nova')

    // Explicit picker open (refreshOnDemand) before next 15m still re-checks cheap local host catalog.
    mockCallStructuredAgentSession.mockResolvedValueOnce({
      origin: 'probe',
      fetchedAt: Date.now(),
      models: [
        modelRow('gpt-5.6-sol', 'GPT-5.6 Sol', true),
        modelRow('gpt-6.2-nova', 'GPT-6.2 Nova'),
        modelRow('gpt-6.3-nova', 'GPT-6.3 Nova')
      ]
    } satisfies AgentSessionModelCatalogResult)

    ensureNativeChatModelEnrichment({
      agent: 'codex',
      hostKey: LOCAL_COMMIT_MESSAGE_HOST_KEY,
      usesHostCatalog: true,
      refreshOnDemand: true,
      discover: (callbacks) =>
        startNativeChatCatalogModelDiscovery(
          'codex',
          context,
          LOCAL_COMMIT_MESSAGE_HOST_KEY,
          callbacks
        )
    })
    await flushMicrotasks()

    expect(mockCallStructuredAgentSession).toHaveBeenCalledTimes(4)
    expect(updates).toHaveLength(3)
    expect(updates[2]).toContain('gpt-6.3-nova')

    unsubscribe()
  })

  it('cancels joinHostModelListingWait continuation timer when last listener unsubscribes', async () => {
    const context = localContext()
    const unsubscribe = subscribeNativeChatEnrichedModels(
      'codex',
      LOCAL_COMMIT_MESSAGE_HOST_KEY,
      () => {}
    )

    mockCallStructuredAgentSession
      .mockResolvedValueOnce({
        origin: 'unknown',
        listingInProgress: true
      } satisfies AgentSessionModelCatalogResult)
      .mockResolvedValueOnce({
        origin: 'unknown',
        listingInProgress: true,
        waitExpired: true
      } satisfies AgentSessionModelCatalogResult)

    ensureNativeChatModelEnrichment({
      agent: 'codex',
      hostKey: LOCAL_COMMIT_MESSAGE_HOST_KEY,
      usesHostCatalog: true,
      discover: (callbacks) =>
        startNativeChatCatalogModelDiscovery(
          'codex',
          context,
          LOCAL_COMMIT_MESSAGE_HOST_KEY,
          callbacks
        )
    })
    await flushMicrotasks()

    // Initial read + first waitForListing ran; a 1s continuation timer is now pending.
    expect(mockCallStructuredAgentSession).toHaveBeenCalledTimes(2)
    expect(mockDiscoverRuntimeCommitMessageModels).not.toHaveBeenCalled()

    // Unsubscribing the last listener cancels the continuation timer and resets pending state.
    unsubscribe()
    vi.advanceTimersByTime(5_000)
    await flushMicrotasks()
    expect(mockCallStructuredAgentSession).toHaveBeenCalledTimes(2)

    // A later mount can start a fresh read cleanly.
    mockCallStructuredAgentSession.mockResolvedValueOnce({
      origin: 'probe',
      fetchedAt: Date.now(),
      models: [modelRow('gpt-6.2-nova', 'GPT-6.2 Nova', true)]
    } satisfies AgentSessionModelCatalogResult)
    ensureNativeChatModelEnrichment({
      agent: 'codex',
      hostKey: LOCAL_COMMIT_MESSAGE_HOST_KEY,
      usesHostCatalog: true,
      discover: (callbacks) =>
        startNativeChatCatalogModelDiscovery(
          'codex',
          context,
          LOCAL_COMMIT_MESSAGE_HOST_KEY,
          callbacks
        )
    })
    await flushMicrotasks()

    expect(mockCallStructuredAgentSession).toHaveBeenCalledTimes(3)
    expect(
      readNativeChatEnrichedModels('codex', LOCAL_COMMIT_MESSAGE_HOST_KEY)?.map((m) => m.id)
    ).toContain('gpt-6.2-nova')
  })

  it('falls back to CLI discovery only when host catalog is unsupported, not when listing or unavailable', async () => {
    const context = localContext()

    // Authoritative unavailable does not spawn CLI fallback.
    mockCallStructuredAgentSession.mockResolvedValueOnce({
      origin: 'unknown',
      unavailable: { reason: 'cliMissing' }
    } satisfies AgentSessionModelCatalogResult)

    ensureNativeChatModelEnrichment({
      agent: 'codex',
      hostKey: LOCAL_COMMIT_MESSAGE_HOST_KEY,
      usesHostCatalog: true,
      discover: (callbacks) =>
        startNativeChatCatalogModelDiscovery(
          'codex',
          context,
          LOCAL_COMMIT_MESSAGE_HOST_KEY,
          callbacks
        )
    })
    await flushMicrotasks()
    expect(mockDiscoverRuntimeCommitMessageModels).not.toHaveBeenCalled()

    // Older host throwing method_not_found falls back to CLI discovery.
    mockCallStructuredAgentSession.mockRejectedValueOnce(new Error('method_not_found'))
    mockDiscoverRuntimeCommitMessageModels.mockResolvedValueOnce({
      success: true,
      catalogOrigin: 'probe',
      models: [{ id: 'gpt-6.2-fallback', label: 'GPT-6.2 Fallback' }]
    })

    ensureNativeChatModelEnrichment({
      agent: 'codex',
      hostKey: LOCAL_COMMIT_MESSAGE_HOST_KEY,
      usesHostCatalog: true,
      refreshOnDemand: true,
      discover: (callbacks) =>
        startNativeChatCatalogModelDiscovery(
          'codex',
          context,
          LOCAL_COMMIT_MESSAGE_HOST_KEY,
          callbacks
        )
    })
    await flushMicrotasks()

    expect(mockDiscoverRuntimeCommitMessageModels).toHaveBeenCalledTimes(1)
    expect(
      readNativeChatEnrichedModels('codex', LOCAL_COMMIT_MESSAGE_HOST_KEY)?.map((m) => m.id)
    ).toContain('gpt-6.2-fallback')
  })

  it('falls back to CLI discovery when a cold listing wait settles empty without unavailable, but not on unavailable', async () => {
    const context = localContext()

    // Cold Claude wait ends with origin: 'unknown' (transient failure, no unavailable) -> CLI fallback recovers.
    mockCallStructuredAgentSession
      .mockResolvedValueOnce({
        origin: 'unknown',
        listingInProgress: true
      } satisfies AgentSessionModelCatalogResult)
      .mockResolvedValueOnce({
        origin: 'unknown'
      } satisfies AgentSessionModelCatalogResult)
    mockDiscoverRuntimeCommitMessageModels.mockResolvedValueOnce({
      success: true,
      catalogOrigin: 'probe',
      models: [{ id: 'claude-sonnet-4-6', label: 'Sonnet 4.6' }]
    })

    ensureNativeChatModelEnrichment({
      agent: 'claude',
      hostKey: LOCAL_COMMIT_MESSAGE_HOST_KEY,
      usesHostCatalog: true,
      discover: (callbacks) =>
        startNativeChatCatalogModelDiscovery(
          'claude',
          context,
          LOCAL_COMMIT_MESSAGE_HOST_KEY,
          callbacks
        )
    })
    await flushMicrotasks()

    expect(mockCallStructuredAgentSession).toHaveBeenCalledTimes(2)
    expect(mockDiscoverRuntimeCommitMessageModels).toHaveBeenCalledTimes(1)
    expect(
      readNativeChatEnrichedModels('claude', LOCAL_COMMIT_MESSAGE_HOST_KEY)?.map((m) => m.id)
    ).toEqual(['claude-sonnet-4-6'])

    // Cold Codex wait ending with authoritative unavailable does NOT spawn CLI fallback.
    mockCallStructuredAgentSession
      .mockResolvedValueOnce({
        origin: 'unknown',
        listingInProgress: true
      } satisfies AgentSessionModelCatalogResult)
      .mockResolvedValueOnce({
        origin: 'unknown',
        unavailable: { reason: 'notSignedIn' }
      } satisfies AgentSessionModelCatalogResult)

    ensureNativeChatModelEnrichment({
      agent: 'codex',
      hostKey: LOCAL_COMMIT_MESSAGE_HOST_KEY,
      usesHostCatalog: true,
      discover: (callbacks) =>
        startNativeChatCatalogModelDiscovery(
          'codex',
          context,
          LOCAL_COMMIT_MESSAGE_HOST_KEY,
          callbacks
        )
    })
    await flushMicrotasks()

    expect(mockCallStructuredAgentSession).toHaveBeenCalledTimes(4)
    expect(mockDiscoverRuntimeCommitMessageModels).toHaveBeenCalledTimes(1)
    expect(readNativeChatEnrichedModels('codex', LOCAL_COMMIT_MESSAGE_HOST_KEY)).toBeNull()
  })

  it('keeps an in-flight CLI discovery probe pending across unmount and delivers models to remounted listeners', async () => {
    const wslCtx = localContext()
    let resolveCli!: (value: unknown) => void
    mockDiscoverRuntimeCommitMessageModels.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveCli = resolve
        })
    )

    const firstUpdates: string[][] = []
    const unsubscribeFirst = subscribeNativeChatEnrichedModels('claude', 'wsl:Ubuntu', (models) =>
      firstUpdates.push(models.map((m) => m.id))
    )
    ensureNativeChatModelEnrichment({
      agent: 'claude',
      hostKey: 'wsl:Ubuntu',
      usesHostCatalog: usesLocalHostModelCatalog('claude', wslCtx, 'wsl:Ubuntu'),
      discover: (callbacks) =>
        startNativeChatCatalogModelDiscovery('claude', wslCtx, 'wsl:Ubuntu', callbacks)
    })
    expect(mockDiscoverRuntimeCommitMessageModels).toHaveBeenCalledTimes(1)

    // Unmount last listener while one-shot CLI probe is still in flight.
    unsubscribeFirst()

    // Remount while still pending: must coalesce onto the existing probe instead of spawning a second CLI process.
    const remountedUpdates: string[][] = []
    const unsubscribeRemounted = subscribeNativeChatEnrichedModels(
      'claude',
      'wsl:Ubuntu',
      (models) => remountedUpdates.push(models.map((m) => m.id))
    )
    ensureNativeChatModelEnrichment({
      agent: 'claude',
      hostKey: 'wsl:Ubuntu',
      usesHostCatalog: usesLocalHostModelCatalog('claude', wslCtx, 'wsl:Ubuntu'),
      discover: (callbacks) =>
        startNativeChatCatalogModelDiscovery('claude', wslCtx, 'wsl:Ubuntu', callbacks)
    })
    expect(mockDiscoverRuntimeCommitMessageModels).toHaveBeenCalledTimes(1)

    resolveCli({
      success: true,
      catalogOrigin: 'probe',
      models: [{ id: 'claude-opus-4-6', label: 'Opus 4.6' }]
    })
    await flushMicrotasks()

    expect(firstUpdates).toHaveLength(0)
    expect(remountedUpdates).toEqual([['claude-opus-4-6']])
    expect(readNativeChatEnrichedModels('claude', 'wsl:Ubuntu')?.map((m) => m.id)).toEqual([
      'claude-opus-4-6'
    ])
    unsubscribeRemounted()
  })

  it('waits on a cold Claude listing, then re-reads it after expiry', async () => {
    const context = localContext()
    mockCallStructuredAgentSession
      .mockResolvedValueOnce({
        origin: 'unknown',
        listingInProgress: true
      } satisfies AgentSessionModelCatalogResult)
      .mockResolvedValueOnce({
        origin: 'probe',
        fetchedAt: Date.now(),
        models: [modelRow('claude-sonnet-4-6', 'Sonnet 4.6', true)]
      } satisfies AgentSessionModelCatalogResult)

    ensureNativeChatModelEnrichment({
      agent: 'claude',
      hostKey: LOCAL_COMMIT_MESSAGE_HOST_KEY,
      usesHostCatalog: usesLocalHostModelCatalog('claude', context, LOCAL_COMMIT_MESSAGE_HOST_KEY),
      discover: (callbacks) =>
        startNativeChatCatalogModelDiscovery(
          'claude',
          context,
          LOCAL_COMMIT_MESSAGE_HOST_KEY,
          callbacks
        )
    })
    await flushMicrotasks()

    expect(mockCallStructuredAgentSession).toHaveBeenCalledTimes(2)
    expect(
      readNativeChatEnrichedModels('claude', LOCAL_COMMIT_MESSAGE_HOST_KEY)?.map((m) => m.id)
    ).toEqual(['claude-sonnet-4-6'])

    // After 15m expiry, Claude re-reads like Codex and picks up newly offered models.
    mockCallStructuredAgentSession.mockResolvedValueOnce({
      origin: 'probe',
      fetchedAt: Date.now(),
      models: [
        modelRow('claude-sonnet-4-6', 'Sonnet 4.6', true),
        modelRow('claude-opus-5-6', 'Opus 5.6')
      ]
    } satisfies AgentSessionModelCatalogResult)
    vi.advanceTimersByTime(EXPIRING_AGENT_MODEL_LISTING_TTL_MS)
    ensureNativeChatModelEnrichment({
      agent: 'claude',
      hostKey: LOCAL_COMMIT_MESSAGE_HOST_KEY,
      usesHostCatalog: true,
      discover: (callbacks) =>
        startNativeChatCatalogModelDiscovery(
          'claude',
          context,
          LOCAL_COMMIT_MESSAGE_HOST_KEY,
          callbacks
        )
    })
    await flushMicrotasks()
    expect(mockCallStructuredAgentSession).toHaveBeenCalledTimes(3)
    expect(
      readNativeChatEnrichedModels('claude', LOCAL_COMMIT_MESSAGE_HOST_KEY)?.map((m) => m.id)
    ).toEqual(['claude-sonnet-4-6', 'claude-opus-5-6'])
  })

  it('updates a local command override from the host without losing rows during a failed read', async () => {
    const context = localContext({ agentCmdOverrides: { codex: '/custom/codex' } })
    const hostKey = LOCAL_COMMIT_MESSAGE_HOST_KEY
    const open = async () => {
      ensureNativeChatModelEnrichment({
        agent: 'codex',
        hostKey,
        usesHostCatalog: usesLocalHostModelCatalog('codex', context, hostKey),
        refreshOnDemand: true,
        discover: (callbacks) =>
          startNativeChatCatalogModelDiscovery('codex', context, hostKey, callbacks)
      })
      await flushMicrotasks()
      return readNativeChatEnrichedModels('codex', hostKey)?.map((row) => row.id)
    }
    mockCallStructuredAgentSession.mockResolvedValueOnce({
      origin: 'probe',
      fetchedAt: Date.now(),
      models: [modelRow('gateway/first', 'First')]
    })
    expect(await open()).toEqual(['gateway/first'])
    mockCallStructuredAgentSession
      .mockResolvedValueOnce({
        origin: 'probe',
        fetchedAt: Date.now(),
        listingInProgress: true,
        models: [modelRow('gateway/partial', 'Partial')]
      })
      .mockRejectedValueOnce(new Error('Listing interrupted'))
    expect(await open()).toEqual(['gateway/first'])
    mockCallStructuredAgentSession.mockRejectedValueOnce(new Error('Host unavailable'))
    mockDiscoverRuntimeCommitMessageModels.mockResolvedValueOnce({ success: false })
    expect(await open()).toEqual(['gateway/first'])
    mockCallStructuredAgentSession.mockResolvedValueOnce({
      origin: 'probe',
      fetchedAt: Date.now(),
      models: [modelRow('gateway/second', 'Second')]
    })
    expect(await open()).toEqual(['gateway/second'])
  })

  it('never re-probes SSH, WSL or paired remote hosts on picker open or expiry', async () => {
    // A local key alone cannot establish that the runtime belongs to this machine.
    for (const [hostKey, ctx] of [
      ['ssh:conn-1', localContext()],
      ['wsl:Ubuntu', localContext()],
      ['runtime:env-1', localContext()],
      [
        LOCAL_COMMIT_MESSAGE_HOST_KEY,
        { ...localContext(), target: { kind: 'environment', environmentId: 'env-1' } }
      ]
    ] as const) {
      ensureNativeChatModelEnrichment({
        agent: 'codex',
        hostKey,
        usesHostCatalog: usesLocalHostModelCatalog('codex', ctx, hostKey),
        refreshOnDemand: true,
        discover: (callbacks) =>
          startNativeChatCatalogModelDiscovery('codex', ctx, hostKey, callbacks)
      })
    }
    await flushMicrotasks()
    expect(mockCallStructuredAgentSession).not.toHaveBeenCalled()
    expect(mockDiscoverRuntimeCommitMessageModels).not.toHaveBeenCalled()

    // Claude on WSL (listModels enabled, non-host-catalog) probes at most once and never re-probes.
    mockDiscoverRuntimeCommitMessageModels.mockResolvedValueOnce({
      success: true,
      catalogOrigin: 'probe',
      models: [{ id: 'claude-opus-4-6', label: 'Opus 4.6' }]
    })
    const wslCtx = localContext()
    ensureNativeChatModelEnrichment({
      agent: 'claude',
      hostKey: 'wsl:Ubuntu',
      usesHostCatalog: usesLocalHostModelCatalog('claude', wslCtx, 'wsl:Ubuntu'),
      discover: (callbacks) =>
        startNativeChatCatalogModelDiscovery('claude', wslCtx, 'wsl:Ubuntu', callbacks)
    })
    await flushMicrotasks()
    expect(mockDiscoverRuntimeCommitMessageModels).toHaveBeenCalledTimes(1)

    vi.advanceTimersByTime(EXPIRING_AGENT_MODEL_LISTING_TTL_MS * 2)
    ensureNativeChatModelEnrichment({
      agent: 'claude',
      hostKey: 'wsl:Ubuntu',
      usesHostCatalog: false,
      refreshOnDemand: true,
      discover: (callbacks) =>
        startNativeChatCatalogModelDiscovery('claude', wslCtx, 'wsl:Ubuntu', callbacks)
    })
    await flushMicrotasks()
    expect(mockDiscoverRuntimeCommitMessageModels).toHaveBeenCalledTimes(1)
  })

  it('keeps OMP lists apart for workspaces on one host, and re-reads one when its picker opens', async () => {
    const list = (worktreeId: string, refreshOnDemand: boolean, hiddenId: string | null) => {
      mockDiscoverRuntimeCommitMessageModels.mockResolvedValueOnce({
        success: true,
        catalogOrigin: 'probe',
        models: ['openai/gpt', 'qwen/coder'].map((id) => ({
          id,
          label: id,
          ...(id === hiddenId ? { hidden: true } : {})
        }))
      })
      ensureNativeChatModelEnrichment({
        agent: 'omp',
        hostKey: nativeChatModelListKey('omp', 'wsl:Ubuntu', worktreeId),
        refreshOnDemand,
        discover: (callbacks) =>
          startNativeChatCatalogModelDiscovery('omp', localContext(), 'wsl:Ubuntu', callbacks)
      })
      return flushMicrotasks()
    }
    const hidden = (worktreeId: string) =>
      readNativeChatEnrichedModels('omp', nativeChatModelListKey('omp', 'wsl:Ubuntu', worktreeId))
        ?.filter((model) => model.hidden)
        .map((model) => model.id)

    await list('wt-1', false, 'openai/gpt')
    await list('wt-2', false, 'qwen/coder')
    expect([hidden('wt-1'), hidden('wt-2')]).toEqual([['openai/gpt'], ['qwen/coder']])

    await list('wt-1', true, null)
    expect([hidden('wt-1'), hidden('wt-2')]).toEqual([[], ['qwen/coder']])
  })
})
