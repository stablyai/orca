import { describe, expect, it, vi } from 'vitest'
import { runClientHostedPageAttachmentRecovery } from './use-client-hosted-page-attachment'

describe('client-hosted page attachment recovery', () => {
  it('awaits host preparation, refreshes worktree session.tabs once, and retries wake once', async () => {
    const order: string[] = []
    const observed: string[] = []
    let viewer: unknown = null
    const outcome = await runClientHostedPageAttachmentRecovery({
      browserPageId: 'page-1',
      pageHostGeneration: 3,
      runtimeEnvironmentId: 'env-1',
      worktreeId: 'repo::/ws',
      mayHostHere: true,
      signal: new AbortController().signal,
      deps: {
        hasAttachedPage: () => false,
        readViewer: vi.fn(async () => {
          order.push('viewer')
          return viewer
        }),
        isInContact: () => true,
        isContainerShown: () => true,
        isGenerationCurrent: () => true,
        ensureHostOnContact: vi.fn(async () => {
          order.push('prepare')
          viewer = { clientId: 'desktop-own' }
        }),
        refreshSessionTabs: vi.fn(async () => {
          order.push('refresh')
        }),
        wakePage: vi.fn((_page, onMounted) => {
          order.push('wake')
          onMounted()
          return () => {}
        }),
        observeOutcome: (key) => observed.push(key)
      }
    })
    expect(outcome).toBe('mounted')
    expect(order).toEqual(['viewer', 'prepare', 'viewer', 'refresh', 'wake'])
    expect(observed).toEqual(['client_hosted_page_recover_ok'])
  })

  it('skips recovery for foreign-desktop tabs (mayHostHere: false)', async () => {
    const readViewer = vi.fn(async () => null)
    const ensureHostOnContact = vi.fn(async () => {})
    const refreshSessionTabs = vi.fn(async () => {})
    const wakePage = vi.fn(() => () => {})
    const observeOutcome = vi.fn()
    const outcome = await runClientHostedPageAttachmentRecovery({
      browserPageId: 'page-1',
      pageHostGeneration: 3,
      runtimeEnvironmentId: 'env-1',
      worktreeId: 'repo::/ws',
      mayHostHere: false,
      signal: new AbortController().signal,
      deps: {
        hasAttachedPage: () => false,
        readViewer,
        isInContact: () => true,
        isContainerShown: () => true,
        isGenerationCurrent: () => true,
        ensureHostOnContact,
        refreshSessionTabs,
        wakePage,
        observeOutcome
      }
    })
    expect(outcome).toBe('aborted')
    expect(readViewer).not.toHaveBeenCalled()
    expect(ensureHostOnContact).not.toHaveBeenCalled()
    expect(refreshSessionTabs).not.toHaveBeenCalled()
    expect(wakePage).not.toHaveBeenCalled()
    expect(observeOutcome).not.toHaveBeenCalled()
  })

  it('aborts cleanly on cancellation or generation change after session.tabs refresh', async () => {
    let currentGen = true
    const wakePage = vi.fn(() => () => {})
    const observeOutcome = vi.fn()
    const outcome = await runClientHostedPageAttachmentRecovery({
      browserPageId: 'page-1',
      pageHostGeneration: 3,
      runtimeEnvironmentId: 'env-1',
      worktreeId: 'repo::/ws',
      mayHostHere: true,
      signal: new AbortController().signal,
      deps: {
        hasAttachedPage: () => false,
        readViewer: async () => ({ clientId: 'desktop-own' }),
        isInContact: () => true,
        isContainerShown: () => true,
        isGenerationCurrent: () => currentGen,
        ensureHostOnContact: async () => {},
        refreshSessionTabs: async () => {
          currentGen = false
        },
        wakePage,
        observeOutcome
      }
    })
    expect(outcome).toBe('aborted')
    expect(wakePage).not.toHaveBeenCalled()
    expect(observeOutcome).not.toHaveBeenCalled()
  })

  it('reports host_unavailable when viewer stays null and wake_failed when retry wake misses', async () => {
    const observed: string[] = []
    const refreshSessionTabs = vi.fn(async () => {})
    const noHost = await runClientHostedPageAttachmentRecovery({
      browserPageId: 'page-1',
      pageHostGeneration: 3,
      runtimeEnvironmentId: 'env-1',
      worktreeId: 'repo::/ws',
      mayHostHere: true,
      signal: new AbortController().signal,
      deps: {
        hasAttachedPage: () => false,
        readViewer: async () => null,
        isInContact: () => true,
        isContainerShown: () => true,
        isGenerationCurrent: () => true,
        ensureHostOnContact: async () => {},
        refreshSessionTabs,
        wakePage: () => () => {},
        observeOutcome: (key) => observed.push(key)
      }
    })
    expect(noHost).toBe('host_unavailable')
    expect(refreshSessionTabs).not.toHaveBeenCalled()

    const failedWake = await runClientHostedPageAttachmentRecovery({
      browserPageId: 'page-1',
      pageHostGeneration: 3,
      runtimeEnvironmentId: 'env-1',
      worktreeId: 'repo::/ws',
      mayHostHere: true,
      freedOnly: true,
      signal: new AbortController().signal,
      deps: {
        hasAttachedPage: () => false,
        readViewer: async () => ({ clientId: 'desktop-own' }),
        isInContact: () => true,
        isContainerShown: () => true,
        isGenerationCurrent: () => true,
        ensureHostOnContact: async () => {},
        refreshSessionTabs,
        wakePage: (_page, _onMounted, onUnavailable, opts) => {
          expect(opts).toEqual({ freedOnly: true })
          onUnavailable()
          return () => {}
        },
        observeOutcome: (key) => observed.push(key)
      }
    })
    expect(failedWake).toBe('wake_failed')
    expect(observed).toEqual([
      'client_hosted_page_recover_host_unavailable',
      'client_hosted_page_recover_wake_failed'
    ])
  })
})
