import { describe, expect, it, vi } from 'vitest'
import {
  createCommand,
  createHarness
} from '../execution/browser-client-page-command-executor-test-harness'
import { createFreedPageFromRestore } from './browser-client-page-freed-record'
import { BrowserClientPageMemorySaver } from './browser-client-page-memory-saver'

describe('freed client page history', () => {
  it('restores a freed page with its history, but never carries it into another profile', async () => {
    const history = {
      entries: [
        { url: 'https://example.com/a', title: 'A', pageState: 'state-a' },
        { url: 'https://example.com/restored', title: 'B', pageState: 'typed-secret' }
      ],
      index: 1
    }
    const wake = async (switchFirst: boolean) => {
      const { dependencies, renderer } = createHarness()
      const saver = new BrowserClientPageMemorySaver({
        pages: new Map(),
        creatingPages: new Map(),
        deferredPages: new Map(),
        failedPages: new Map(),
        maxPages: () => 8,
        dependencies: {
          ...dependencies,
          guestBinding: { ...dependencies.guestBinding, bindReplacement: vi.fn() }
        },
        authority: () => dependencies,
        isSettled: () => true,
        assertAvailable: () => {},
        retireSupersededExecutionHostPages: async () => {},
        cleanupPage: async () => {}
      })
      saver.admitDeferred('page-a', {
        ...createFreedPageFromRestore({
          ...createCommand('createPage'),
          command: {
            type: 'restorePage',
            browserProfileId: 'profile-a',
            executionHostKey: 'execution-host-a',
            url: 'https://example.com/restored'
          }
        }),
        history
      })
      if (switchFirst) {
        await saver.executeCommand(
          {
            ...createCommand('createPage'),
            command: {
              type: 'switchProfile',
              nextPageHostGeneration: 8,
              profile: { id: 'profile-work', scope: 'isolated', label: 'Work' }
            }
          },
          new AbortController().signal,
          async () => {}
        )
      }
      await expect(saver.wake('page-a')).resolves.toBe(true)
      const { navigateGuest } = dependencies.routeWebContents
      await vi.waitFor(() => expect(navigateGuest).toHaveBeenCalledTimes(1))
      return { mount: renderer.mountPage.mock.calls[0], navigate: navigateGuest.mock.calls[0] }
    }

    const restored = await wake(false)
    expect(restored.mount).toContainEqual(expect.objectContaining({ restoresHistory: true }))
    expect(restored.navigate).toContain(history)

    const switched = await wake(true)
    expect(switched.mount).toContainEqual(expect.objectContaining({ restoresHistory: false }))
    expect(JSON.stringify(switched)).not.toContain('typed-secret')
  })

  it('awaits an in-flight deferredPages entry until admitDeferred, cancelWakes, or close', async () => {
    const makeSaver = () => {
      const { dependencies } = createHarness()
      const base = createCommand('createPage')
      const deferredPages = new Map([
        [
          'page-def',
          {
            browserPageId: 'page-def',
            authorityRuntimeId: base.authorityRuntimeId,
            authorityEpoch: base.authorityEpoch,
            browserHostClientId: base.browserHostClientId,
            browserHostGeneration: base.browserHostGeneration,
            pageHostGeneration: 5,
            browserProfileId: 'profile-a',
            executionHostKey: 'execution-host-a',
            state: 'active' as const
          }
        ]
      ])
      const saver = new BrowserClientPageMemorySaver({
        pages: new Map(),
        creatingPages: new Map(),
        deferredPages,
        failedPages: new Map(),
        maxPages: () => 8,
        dependencies,
        authority: () => dependencies,
        isSettled: () => true,
        assertAvailable: () => {},
        retireSupersededExecutionHostPages: async () => {},
        cleanupPage: async () => {}
      })
      return { saver, deferredPages }
    }

    const admitted = makeSaver()
    const wakePromise = admitted.saver.wake('page-def', 1, 5)
    expect(wakePromise).not.toBeNull()
    admitted.saver.admitDeferred(
      'page-def',
      createFreedPageFromRestore({
        ...createCommand('createPage'),
        browserPageId: 'page-def',
        pageHostGeneration: 5,
        command: {
          type: 'restorePage',
          browserProfileId: 'profile-a',
          executionHostKey: 'execution-host-a',
          url: 'https://example.com/deferred'
        }
      })
    )
    admitted.deferredPages.delete('page-def')
    await expect(wakePromise).resolves.toBe(true)

    const cancelled = makeSaver()
    const cancelledWake = cancelled.saver.wake('page-def', 1, 5)
    expect(cancelledWake).not.toBeNull()
    cancelled.saver.cancelWakes()
    await expect(cancelledWake).resolves.toBe(false)

    const closed = makeSaver()
    const closedWake = closed.saver.wake('page-def', 1, 5)
    expect(closedWake).not.toBeNull()
    await closed.saver.close()
    await expect(closedWake).resolves.toBe(false)
  })

  it('freedOnly rejects live, retiring, foreign-renderer, and failed guests while reviving matching freed ones', async () => {
    const { dependencies } = createHarness()
    const pages = new Map()
    const failedPages = new Map()
    const saver = new BrowserClientPageMemorySaver({
      pages,
      creatingPages: new Map(),
      deferredPages: new Map(),
      failedPages,
      maxPages: () => 8,
      dependencies,
      authority: () => dependencies,
      isSettled: () => true,
      assertAvailable: () => {},
      retireSupersededExecutionHostPages: async () => {},
      cleanupPage: async () => {}
    })
    // Live guest on renderer 2 must not be relocated to renderer 1 under freedOnly.
    const liveCmd = createCommand('createPage')
    pages.set('page-live', {
      generation: 3,
      inventory: {
        browserPageId: 'page-live',
        authorityRuntimeId: liveCmd.authorityRuntimeId,
        authorityEpoch: liveCmd.authorityEpoch,
        browserHostClientId: liveCmd.browserHostClientId,
        browserHostGeneration: liveCmd.browserHostGeneration,
        pageHostGeneration: 3,
        browserProfileId: 'profile-a',
        executionHostKey: 'execution-host-a',
        state: 'active'
      },
      createEvent: liveCmd,
      registration: { webContentsId: 99 },
      renderer: { rendererWebContentsId: 2, isCurrent: () => true },
      lifecycleClaim: { whenDestroyed: Promise.resolve(), isCurrent: () => true },
      retiring: null,
      reconciling: false
    })
    expect(saver.wake('page-live', 1, 3, true)).toBeNull()

    // Freed page owned by another window (renderer 2) must be rejected by renderer 1.
    const baseFreed = createFreedPageFromRestore({
      ...createCommand('createPage'),
      browserPageId: 'page-foreign',
      pageHostGeneration: 4,
      command: {
        type: 'restorePage',
        browserProfileId: 'profile-a',
        executionHostKey: 'execution-host-a',
        url: 'https://example.com/foreign'
      }
    })
    saver.admitDeferred('page-foreign', { ...baseFreed, rendererWebContentsId: 2 })
    expect(saver.wake('page-foreign', 1, 4, true)).toBeNull()

    // Failed page must be rejected under freedOnly even if a freed entry exists.
    saver.admitDeferred('page-failed', {
      ...baseFreed,
      inventory: { ...baseFreed.inventory, browserPageId: 'page-failed', pageHostGeneration: 7 },
      rendererWebContentsId: 1
    })
    failedPages.set('page-failed', {
      ...baseFreed.inventory,
      browserPageId: 'page-failed',
      pageHostGeneration: 7,
      state: 'outcomeUnknown'
    })
    expect(saver.wake('page-failed', 1, 7, true)).toBeNull()

    // Matching freed page owned by sender (renderer 1) revives cleanly.
    saver.admitDeferred('page-own', {
      ...baseFreed,
      inventory: { ...baseFreed.inventory, browserPageId: 'page-own', pageHostGeneration: 6 },
      rendererWebContentsId: 1
    })
    await expect(saver.wake('page-own', 1, 6, true)).resolves.toBe(true)
  })
})
