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

const CMD = createCommand('createPage')
const PROF = { browserProfileId: 'profile-a', executionHostKey: 'execution-host-a' }
const makeInv = (
  browserPageId: string,
  pageHostGeneration: number,
  state: BrowserClientHostedPageInventory['state'] = 'active'
): BrowserClientHostedPageInventory => ({
  ...CMD,
  ...PROF,
  browserPageId,
  pageHostGeneration,
  state
})
const makeFreed = (browserPageId: string, pageHostGeneration: number, url: string) =>
  createFreedPageFromRestore({
    ...CMD,
    browserPageId,
    pageHostGeneration,
    command: { type: 'restorePage', ...PROF, url }
  })
const makeSaver = (
  deferredPages = new Map<string, BrowserClientHostedPageInventory>(),
  depsArg?: BrowserClientPageCommandExecutorDependencies
) => {
  const h = createHarness()
  const deps = depsArg ?? h.dependencies
  const pages = new Map<string, BrowserClientRetainedPage>()
  const failedPages = new Map<string, BrowserClientHostedPageInventory>()
  const noop = async () => {}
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
    retireSupersededExecutionHostPages: noop,
    cleanupPage: noop
  })
  return { ...h, saver, pages, deferredPages, failedPages }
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

  it('handles deferredPages wakes, relocation retry, freedOnly guards, and skipReopen isolation', async () => {
    const mk = () => makeSaver(new Map([['page-def', makeInv('page-def', 5)]]))
    const [a, b, c] = [mk(), mk(), mk()]
    const [w1, w2, w3] = [a, b, c].map((x) => x.saver.wake('page-def', 1, 5))
    a.saver.admitDeferred('page-def', makeFreed('page-def', 5, 'https://example.com/d'))
    a.deferredPages.delete('page-def')
    b.saver.cancelWakes()
    await c.saver.close()
    expect(await Promise.all([w1, w2, w3])).toEqual([true, false, false])

    const two = (idA: number, idB: number) => {
      const { dependencies, renderer } = createHarness()
      const r = (id: number) => ({ ...renderer, rendererWebContentsId: id, isCurrent: () => true })
      return { ...dependencies, selectRenderer: (id?: number) => (id === idB ? r(idB) : r(idA)) }
    }
    const moved = makeSaver(new Map([['page-move', makeInv('page-move', 5)]]), two(10, 20))
    const wakes = [moved.saver.wake('page-move', 10, 5), moved.saver.wake('page-move', 20, 5)]
    moved.saver.admitDeferred('page-move', makeFreed('page-move', 5, 'https://example.com/moved'))
    moved.deferredPages.delete('page-move')
    expect(await Promise.all(wakes)).toEqual([true, true])
    expect(moved.pages.get('page-move')?.renderer.rendererWebContentsId).toBe(20)

    const { saver, pages, failedPages } = makeSaver(undefined, two(1, 2))
    const admit = (id: string, g: number, rid: number) =>
      saver.admitDeferred(id, {
        ...makeFreed(id, g, `https://e.co/${id}`),
        rendererWebContentsId: rid
      })
    admit('live', 3, 2)
    admit('ret', 3, 1)
    admit('for', 4, 2)
    admit('fail', 7, 1)
    admit('own', 6, 1)
    await expect(saver.wake('live', 2, 3)).resolves.toBe(true)
    await expect(saver.wake('ret', 1, 3)).resolves.toBe(true)
    pages.get('ret')!.retiring = new Promise(() => {})
    failedPages.set('fail', makeInv('fail', 7, 'outcomeUnknown'))
    const rejected = [
      saver.wake('live', 1, 3, true),
      saver.wake('ret', 1, 3, true),
      saver.wake('for', 1, 4, true),
      saver.wake('fail', 1, 7, true)
    ]
    expect(rejected).toEqual([null, null, null, null])
    await expect(saver.wake('own', 1, 6, true)).resolves.toBe(true)

    const h2 = createHarness()
    const gate = Promise.withResolvers<{ webContentsId: number }>()
    h2.renderer.mountPage.mockReturnValueOnce(gate.promise)
    const guestBinding = { ...h2.dependencies.guestBinding, bindReplacement: vi.fn() }
    const s2 = makeSaver(undefined, { ...h2.dependencies, guestBinding })
    s2.saver.admitDeferred('page-a', makeFreed('page-a', 7, 'https://example.com/stale-old'))
    const cmd = s2.saver.executeCommand(
      { ...CMD, command: { type: 'navigate', url: 'https://example.com/new' } },
      new AbortController().signal,
      async () => 'done'
    )
    await vi.waitFor(() => expect(h2.renderer.mountPage).toHaveBeenCalledTimes(1))
    const raced = s2.saver.wake('page-a', 1, 7, true)
    gate.resolve({ webContentsId: 77 })
    expect(await Promise.all([cmd, raced])).toEqual(['done', true])
    expect(h2.dependencies.routeWebContents.navigateGuest).not.toHaveBeenCalled()
  })
})
