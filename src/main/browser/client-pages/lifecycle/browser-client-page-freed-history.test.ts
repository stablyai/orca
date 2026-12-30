import { describe, expect, it, vi } from 'vitest'
import type { BrowserClientHostedPageInventory } from '#shared/browser/client-hosting/browser-client-host-protocol'
import type { BrowserClientPageCommandExecutorDependencies } from '../execution/browser-client-page-command-executor-dependencies'
import {
  createCommand,
  createHarness
} from '../execution/browser-client-page-command-executor-test-harness'
import type { BrowserClientRetainedPage } from './browser-client-page-retained-state'
import { createFreedPageFromRestore } from './browser-client-page-freed-record'
import { BrowserClientPageMemorySaver } from './browser-client-page-memory-saver'

const BASE_CMD = createCommand('createPage')
const makeInv = (
  browserPageId: string,
  pageHostGeneration: number,
  state: BrowserClientHostedPageInventory['state'] = 'active'
): BrowserClientHostedPageInventory => ({
  browserPageId,
  authorityRuntimeId: BASE_CMD.authorityRuntimeId,
  authorityEpoch: BASE_CMD.authorityEpoch,
  browserHostClientId: BASE_CMD.browserHostClientId,
  browserHostGeneration: BASE_CMD.browserHostGeneration,
  pageHostGeneration,
  browserProfileId: 'profile-a',
  executionHostKey: 'execution-host-a',
  state
})

const makeFreed = (browserPageId: string, pageHostGeneration: number, url: string) =>
  createFreedPageFromRestore({
    ...BASE_CMD,
    browserPageId,
    pageHostGeneration,
    command: {
      type: 'restorePage',
      browserProfileId: 'profile-a',
      executionHostKey: 'execution-host-a',
      url
    }
  })

const makeSaver = (
  deferredPages = new Map<string, BrowserClientHostedPageInventory>(),
  dependencies?: BrowserClientPageCommandExecutorDependencies
) => {
  const harness = createHarness()
  const deps = dependencies ?? harness.dependencies
  const pages = new Map<string, BrowserClientRetainedPage>()
  const failedPages = new Map<string, BrowserClientHostedPageInventory>()
  const saver = new BrowserClientPageMemorySaver({
    pages,
    creatingPages: new Map(),
    deferredPages,
    failedPages,
    maxPages: () => 8,
    dependencies: deps,
    authority: () => deps,
    isSettled: () => true,
    assertAvailable: () => {},
    retireSupersededExecutionHostPages: async () => {},
    cleanupPage: async () => {}
  })
  return { ...harness, saver, pages, deferredPages, failedPages }
}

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
    const mk = () => makeSaver(new Map([['page-def', makeInv('page-def', 5)]]))
    const a = mk()
    const w1 = a.saver.wake('page-def', 1, 5)
    a.saver.admitDeferred('page-def', makeFreed('page-def', 5, 'https://example.com/d'))
    a.deferredPages.delete('page-def')
    await expect(w1).resolves.toBe(true)

    const b = mk()
    const w2 = b.saver.wake('page-def', 1, 5)
    b.saver.cancelWakes()
    await expect(w2).resolves.toBe(false)

    const c = mk()
    const w3 = c.saver.wake('page-def', 1, 5)
    await c.saver.close()
    await expect(w3).resolves.toBe(false)
  })

  it('freedOnly rejects live, retiring, foreign-renderer, and failed guests while reviving matching freed ones', async () => {
    const { dependencies, renderer } = createHarness()
    const renderer1 = { ...renderer, rendererWebContentsId: 1, isCurrent: () => true }
    const renderer2 = { ...renderer, rendererWebContentsId: 2, isCurrent: () => true }
    const { saver, pages, failedPages } = makeSaver(undefined, {
      ...dependencies,
      selectRenderer: (id?: number) => (id === 2 ? renderer2 : renderer1)
    })
    const admit = (id: string, gen: number, rendererWebContentsId: number) =>
      saver.admitDeferred(id, {
        ...makeFreed(id, gen, `https://example.com/${id}`),
        rendererWebContentsId
      })
    // Publish real live and retiring pages without type casts.
    admit('page-live', 3, 2)
    await expect(saver.wake('page-live', 2, 3)).resolves.toBe(true)
    admit('page-retiring', 3, 1)
    await expect(saver.wake('page-retiring', 1, 3)).resolves.toBe(true)
    pages.get('page-retiring')!.retiring = new Promise(() => {})

    admit('page-foreign', 4, 2)
    admit('page-failed', 7, 1)
    failedPages.set('page-failed', makeInv('page-failed', 7, 'outcomeUnknown'))
    admit('page-own', 6, 1)
    for (const [id, gen] of [
      ['page-live', 3],
      ['page-retiring', 3],
      ['page-foreign', 4],
      ['page-failed', 7]
    ] as const) {
      expect(saver.wake(id, 1, gen, true)).toBeNull()
    }
    await expect(saver.wake('page-own', 1, 6, true)).resolves.toBe(true)
  })

  it('freedOnly racing a skipReopen command wake never mutates needsReopen or dispatches the old URL', async () => {
    const { dependencies, renderer } = createHarness()
    const mountGate = Promise.withResolvers<{ webContentsId: number }>()
    renderer.mountPage.mockReturnValueOnce(mountGate.promise)
    const { saver } = makeSaver(undefined, {
      ...dependencies,
      guestBinding: { ...dependencies.guestBinding, bindReplacement: vi.fn() }
    })
    saver.admitDeferred('page-a', makeFreed('page-a', 7, 'https://example.com/stale-old'))
    const cmd = saver.executeCommand(
      {
        ...createCommand('createPage'),
        command: { type: 'navigate', url: 'https://example.com/new' }
      },
      new AbortController().signal,
      async () => 'done'
    )
    await vi.waitFor(() => expect(renderer.mountPage).toHaveBeenCalledTimes(1))
    const racedWake = saver.wake('page-a', 1, 7, true)
    expect(racedWake).not.toBeNull()
    mountGate.resolve({ webContentsId: 77 })
    await expect(cmd).resolves.toBe('done')
    await expect(racedWake).resolves.toBe(true)
    expect(dependencies.routeWebContents.navigateGuest).not.toHaveBeenCalled()
  })

  it('deferred wait does not consume window B cross-window relocation retry', async () => {
    const { dependencies, renderer } = createHarness()
    const rendererA = { ...renderer, rendererWebContentsId: 10, isCurrent: () => true }
    const rendererB = { ...renderer, rendererWebContentsId: 20, isCurrent: () => true }
    const { saver, pages, deferredPages } = makeSaver(
      new Map([['page-move', makeInv('page-move', 5)]]),
      { ...dependencies, selectRenderer: (id?: number) => (id === 20 ? rendererB : rendererA) }
    )
    const wakeA = saver.wake('page-move', 10, 5)
    const wakeB = saver.wake('page-move', 20, 5)
    saver.admitDeferred('page-move', makeFreed('page-move', 5, 'https://example.com/moved'))
    deferredPages.delete('page-move')
    await expect(wakeA).resolves.toBe(true)
    await expect(wakeB).resolves.toBe(true)
    expect(pages.get('page-move')?.renderer.rendererWebContentsId).toBe(20)
  })
})
