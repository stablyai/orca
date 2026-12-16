import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserClientHostCommandEvent } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import { BrowserClientHostCommandDispatcher } from '../../client-hosts/commands/browser-client-host-command-dispatcher'
import { BrowserClientPageCommandExecutor } from '../execution/browser-client-page-command-executor'
import {
  createCommand,
  createHarness
} from '../execution/browser-client-page-command-executor-test-harness'
import * as memoryRegistry from './browser-client-page-memory-registry'
import { wakeBrowserClientPage } from './browser-client-page-memory-registry'
import {
  createFreedPageFromRestore,
  dropFreedPage,
  type FreedPage
} from './browser-client-page-freed-record'
import {
  commitFreedLivePage,
  recreateFreedBrowserClientPage
} from './browser-client-page-freed-operations'
import { assertBrowserClientPageAdmission } from './browser-client-page-admission'

const activeExecutors: BrowserClientPageCommandExecutor[] = []

function trackHarness(options?: { maxPages?: number; bindReplacement?: boolean }) {
  const harness = createHarness(options)
  if (options?.bindReplacement) {
    const executor = new BrowserClientPageCommandExecutor({
      ...harness.dependencies,
      guestBinding: { ...harness.dependencies.guestBinding, bindReplacement: vi.fn() }
    })
    activeExecutors.push(harness.executor, executor)
    return { ...harness, executor }
  }
  activeExecutors.push(harness.executor)
  return harness
}

afterEach(async () => {
  while (activeExecutors.length > 0) {
    await activeExecutors.pop()?.close()
  }
})

function createRestoreCommand(
  overrides: Partial<BrowserClientHostCommandEvent> = {},
  url: string | null = 'https://example.com/restored'
): BrowserClientHostCommandEvent {
  return {
    ...createCommand('createPage', overrides),
    commandId: 'restore-a',
    command: {
      type: 'restorePage',
      browserProfileId: 'profile-a',
      executionHostKey: 'execution-host-a',
      ...(url !== null ? { url } : {})
    }
  }
}

describe('BrowserClientPageMemorySaver lazy restoration', () => {
  it('completes modern deferred createPage + navigate without spawning a webview and wakes on view', async () => {
    const { executor, renderer, dependencies } = trackHarness()
    const createEvent = createCommand('createPage', {
      command: {
        type: 'createPage',
        browserProfileId: 'profile-a',
        executionHostKey: 'execution-host-a',
        initialUrl: 'https://kagi.com/search?q=orca&token=secret-token',
        deferred: true
      }
    })
    const dispatcher = new BrowserClientHostCommandDispatcher({
      authority: createEvent,
      handler: (event, signal, close) => executor.handle(event, signal, close),
      acquireInitialization: (event) => executor.acquireInitialization(event)
    })

    await expect(dispatcher.dispatch(createEvent)).resolves.toEqual({ status: 'completed' })
    expect(renderer.mountPage).not.toHaveBeenCalled()
    expect(executor.snapshotPageInventory()).toEqual([
      expect.objectContaining({
        browserPageId: 'page-a',
        state: 'outcomeUnknown',
        currentUrl: 'https://kagi.com/search?q=orca'
      })
    ])

    const navEvent = createCommand('navigate', {
      command: { type: 'navigate', url: 'https://kagi.com/search?q=orca&token=secret-token' }
    })
    await expect(dispatcher.dispatch(navEvent)).resolves.toEqual({
      status: 'completed',
      value: 'https://kagi.com/search?q=orca'
    })
    expect(renderer.mountPage).not.toHaveBeenCalled()
    expect(dependencies.routeWebContents.navigateGuest).not.toHaveBeenCalled()
    expect(executor.hasPage('page-a', 7)).toBe(true)
    expect(executor.hostsPage('page-a')).toBe(true)
    expect(executor.snapshotPageInventory()).toEqual([
      expect.objectContaining({
        browserPageId: 'page-a',
        state: 'active',
        currentUrl: 'https://kagi.com/search?q=orca'
      })
    ])

    await expect(wakeBrowserClientPage('page-a')).resolves.toBe(true)
    expect(renderer.mountPage).toHaveBeenCalledTimes(1)
    expect(dependencies.routeWebContents.navigateGuest).toHaveBeenCalledWith(
      expect.anything(),
      'https://kagi.com/search?q=orca'
    )
    await dispatcher.close()
  })

  it('registers legacy restorePage as freed, validates URLs upfront, and wakes on view', async () => {
    const { executor, renderer, dependencies } = trackHarness()
    const signal = new AbortController().signal

    const invalid = await executor.handle(createRestoreCommand({}, 'file:///etc/passwd'), signal)
    expect(invalid).toEqual({
      status: 'failed',
      errorCode: 'browser_client_page_navigation_invalid'
    })
    expect(executor.hostsPage('page-a')).toBe(false)

    const restored = await executor.handle(createRestoreCommand(), signal)
    expect(restored).toEqual({ status: 'completed' })
    expect(renderer.mountPage).not.toHaveBeenCalled()
    expect(dependencies.routeWebContents.navigateGuest).not.toHaveBeenCalled()

    await expect(wakeBrowserClientPage('page-a')).resolves.toBe(true)
    expect(renderer.mountPage).toHaveBeenCalledTimes(1)
    expect(dependencies.routeWebContents.navigateGuest).toHaveBeenCalledWith(
      expect.anything(),
      'https://example.com/restored'
    )
  })

  it('handles reclaimPage, switchProfile, and closePage on a freed page without mounting a webview', async () => {
    const { executor, renderer } = trackHarness({ bindReplacement: true })
    const signal = new AbortController().signal

    expect(await executor.handle(createRestoreCommand({}, null), signal)).toEqual({
      status: 'completed'
    })
    expect(executor.snapshotPageInventory()[0]?.currentUrl).toBeUndefined()

    // Reclaim a freed page with no currentUrl cleanly.
    const reclaimed = await executor.handle(
      {
        ...createCommand('createPage', { pageHostGeneration: 8, commandSequence: 2 }),
        commandId: 'reclaim-a',
        command: {
          type: 'reclaimPage',
          browserProfileId: 'profile-a',
          executionHostKey: 'execution-host-a',
          previousAuthority: {
            authorityRuntimeId: 'runtime-a',
            authorityEpoch: 'epoch-a',
            browserHostClientId: 'client-a',
            browserHostGeneration: 3,
            pageHostGeneration: 7
          }
        }
      },
      signal
    )
    expect(reclaimed).toEqual({ status: 'completed' })
    expect(renderer.mountPage).not.toHaveBeenCalled()
    expect(executor.hasPage('page-a', 8)).toBe(true)
    expect(executor.snapshotPageInventory()[0]?.currentUrl).toBeUndefined()

    // Switch profile on a freed page in-place without spawning a webview.
    const switched = await executor.handle(
      {
        ...createCommand('createPage', { pageHostGeneration: 8, commandSequence: 3 }),
        commandId: 'switch-a',
        command: {
          type: 'switchProfile',
          nextPageHostGeneration: 9,
          profile: { id: 'profile-b', scope: 'isolated', label: 'Work' }
        }
      },
      signal
    )
    expect(switched).toEqual({ status: 'completed' })
    expect(renderer.mountPage).not.toHaveBeenCalled()
    expect(executor.hasPage('page-a', 9)).toBe(true)
    expect(executor.snapshotPageInventory()[0]?.browserProfileId).toBe('profile-b')

    const closed = await executor.handle(
      {
        ...createCommand('createPage', { pageHostGeneration: 9, commandSequence: 4 }),
        commandId: 'close-a',
        command: {
          type: 'closePage',
          targetAuthority: {
            authorityRuntimeId: 'runtime-a',
            authorityEpoch: 'epoch-a',
            browserHostClientId: 'client-a',
            browserHostGeneration: 3,
            pageHostGeneration: 9
          }
        }
      },
      signal
    )
    expect(closed).toEqual({ status: 'completed' })
    expect(renderer.mountPage).not.toHaveBeenCalled()
    expect(executor.hostsPage('page-a')).toBe(false)
  })

  it('awaits reopen before non-goto automation and skips reopen on browser.goto', async () => {
    const { executor, renderer, dependencies } = trackHarness()
    const signal = new AbortController().signal
    const events: string[] = []
    let finishNav!: () => void
    dependencies.routeWebContents.navigateGuest = vi.fn(async () => {
      events.push('navigate-start')
      await new Promise<void>((resolve) => {
        finishNav = resolve
      })
      events.push('navigate-end')
      return true
    })
    dependencies.executeAutomation = vi.fn(async () => {
      events.push('automation')
      return { clicked: true }
    })

    expect(await executor.handle(createRestoreCommand(), signal)).toEqual({ status: 'completed' })

    const automationPromise = executor.handle(
      {
        ...createCommand('navigate', { commandSequence: 2 }),
        commandId: 'auto-1',
        command: { type: 'automation', method: 'browser.eval', params: { expression: '1' } }
      },
      signal
    )

    // Wait until navigateGuest has started; automation must not have run yet.
    await vi.waitFor(() => expect(events).toEqual(['navigate-start']))
    finishNav()
    await expect(automationPromise).resolves.toEqual({
      status: 'completed',
      value: { clicked: true }
    })
    expect(events).toEqual(['navigate-start', 'navigate-end', 'automation'])
    expect(renderer.mountPage).toHaveBeenCalledTimes(1)

    // Now test browser.goto skips reopen on a fresh lazily restored page.
    const harness2 = trackHarness()
    expect(await harness2.executor.handle(createRestoreCommand(), signal)).toEqual({
      status: 'completed'
    })
    const gotoResult = await harness2.executor.handle(
      {
        ...createCommand('navigate', { commandSequence: 2 }),
        commandId: 'goto-1',
        command: {
          type: 'automation',
          method: 'browser.goto',
          params: { url: 'https://example.com/new' }
        }
      },
      signal
    )
    expect(gotoResult).toEqual({ status: 'completed', value: { clicked: true } })
    expect(harness2.renderer.mountPage).toHaveBeenCalledTimes(1)
    expect(harness2.dependencies.routeWebContents.navigateGuest).not.toHaveBeenCalled()
  })

  it('rejects stale or aborted commands on freed pages without spawning a webview or dropping state', async () => {
    const { executor, renderer } = trackHarness()
    const liveSignal = new AbortController().signal
    expect(await executor.handle(createRestoreCommand(), liveSignal)).toEqual({
      status: 'completed'
    })

    const stale = await executor.handle(
      createCommand('navigate', { pageHostGeneration: 99 }),
      liveSignal
    )
    expect(stale).toEqual({
      status: 'failed',
      errorCode: 'browser_client_page_generation_stale'
    })
    expect(renderer.mountPage).not.toHaveBeenCalled()

    const aborted = new AbortController()
    aborted.abort()
    const abortedClose = await executor.handle(
      {
        ...createCommand('createPage', { pageHostGeneration: 7, commandSequence: 2 }),
        commandId: 'close-aborted',
        command: {
          type: 'closePage',
          targetAuthority: {
            authorityRuntimeId: 'runtime-a',
            authorityEpoch: 'epoch-a',
            browserHostClientId: 'client-a',
            browserHostGeneration: 3,
            pageHostGeneration: 7
          }
        }
      },
      aborted.signal
    )
    expect(abortedClose.status).toBe('failed')
    expect(executor.hostsPage('page-a')).toBe(true)
  })

  it('does not leak memory owner registration when maxPages validation throws', () => {
    const { dependencies } = trackHarness()
    const registerSpy = vi.spyOn(memoryRegistry, 'registerBrowserClientPageMemoryOwner')
    try {
      expect(() => new BrowserClientPageCommandExecutor({ ...dependencies, maxPages: 0 })).toThrow(
        'browser_client_page_limit_invalid'
      )
      expect(registerSpy).not.toHaveBeenCalled()
    } finally {
      registerSpy.mockRestore()
    }
  })

  it('clears deferredPages when dispatcher closes mid-deferred-init so reconnect can re-admit the page', async () => {
    const { executor, renderer } = trackHarness()
    const createEvent = createCommand('createPage', {
      command: {
        type: 'createPage',
        browserProfileId: 'profile-a',
        executionHostKey: 'execution-host-a',
        initialUrl: 'https://example.com/mid-init',
        deferred: true
      }
    })
    const dispatcher = new BrowserClientHostCommandDispatcher({
      authority: createEvent,
      handler: (event, signal, close) => executor.handle(event, signal, close),
      acquireInitialization: (event) => executor.acquireInitialization(event)
    })

    await expect(dispatcher.dispatch(createEvent)).resolves.toEqual({ status: 'completed' })
    expect(executor.snapshotPageInventory()).toHaveLength(1)

    // Dispatcher closes between createPage and navigate (e.g., authority replacement).
    await dispatcher.close()
    expect(executor.snapshotPageInventory()).toEqual([])

    // Page ID is no longer zombied: a subsequent restore or deferred create succeeds cleanly.
    const signal = new AbortController().signal
    await expect(executor.handle(createRestoreCommand(), signal)).resolves.toEqual({
      status: 'completed'
    })
    expect(renderer.mountPage).not.toHaveBeenCalled()
  })

  it('supports closePage during deferred init without touching the renderer', async () => {
    const { executor, renderer } = trackHarness()
    const createEvent = createCommand('createPage', {
      command: {
        type: 'createPage',
        browserProfileId: 'profile-a',
        executionHostKey: 'execution-host-a',
        initialUrl: 'https://example.com/cancel-me',
        deferred: true
      }
    })
    const dispatcher = new BrowserClientHostCommandDispatcher({
      authority: createEvent,
      handler: (event, signal, close) => executor.handle(event, signal, close),
      acquireInitialization: (event) => executor.acquireInitialization(event)
    })

    await expect(dispatcher.dispatch(createEvent)).resolves.toEqual({ status: 'completed' })
    const closeEvent: BrowserClientHostCommandEvent = {
      ...createCommand('createPage', { commandSequence: 2 }),
      commandId: 'close-deferred',
      command: {
        type: 'closePage',
        targetAuthority: {
          authorityRuntimeId: 'runtime-a',
          authorityEpoch: 'epoch-a',
          browserHostClientId: 'client-a',
          browserHostGeneration: 3,
          pageHostGeneration: 7
        }
      }
    }
    await expect(dispatcher.dispatch(closeEvent)).resolves.toEqual({ status: 'completed' })
    expect(executor.snapshotPageInventory()).toEqual([])
    expect(renderer.mountPage).not.toHaveBeenCalled()
    await dispatcher.close()
  })

  it('switches profile in place on a freed page and wakes directly onto the new profile', async () => {
    const { executor, renderer, dependencies } = trackHarness({ bindReplacement: true })
    const signal = new AbortController().signal

    await expect(
      executor.handle(createRestoreCommand({}, 'https://example.com/keep-me'), signal)
    ).resolves.toEqual({ status: 'completed' })

    await expect(
      executor.handle(
        {
          ...createCommand('createPage', { pageHostGeneration: 7, commandSequence: 2 }),
          commandId: 'switch-before-wake',
          command: {
            type: 'switchProfile',
            nextPageHostGeneration: 8,
            profile: { id: 'profile-work', scope: 'isolated', label: 'Work' }
          }
        },
        signal
      )
    ).resolves.toEqual({ status: 'completed' })
    expect(renderer.mountPage).not.toHaveBeenCalled()

    await expect(wakeBrowserClientPage('page-a')).resolves.toBe(true)
    expect(renderer.mountPage).toHaveBeenCalledTimes(1)
    expect(dependencies.routeSessions.preparePage).toHaveBeenCalledWith(
      expect.objectContaining({
        pageHostGeneration: 8,
        identity: expect.objectContaining({ browserProfileId: 'profile-work' })
      })
    )
    expect(dependencies.routeWebContents.navigateGuest).toHaveBeenCalledWith(
      expect.anything(),
      'https://example.com/keep-me'
    )
  })

  it('rejects invalid navigate, browser.goto, and conflicting restorePage without waking or dropping freed state', async () => {
    const { executor, renderer } = trackHarness()
    const signal = new AbortController().signal
    await expect(executor.handle(createRestoreCommand(), signal)).resolves.toEqual({
      status: 'completed'
    })

    await expect(
      executor.handle(
        createCommand('navigate', { command: { type: 'navigate', url: 'file:///etc/passwd' } }),
        signal
      )
    ).resolves.toEqual({
      status: 'failed',
      errorCode: 'browser_client_page_navigation_invalid'
    })
    await expect(
      executor.handle(
        {
          ...createCommand('navigate', { commandSequence: 2 }),
          commandId: 'bad-goto',
          command: {
            type: 'automation',
            method: 'browser.goto',
            params: { url: 'file:///etc/passwd' }
          }
        },
        signal
      )
    ).resolves.toEqual({
      status: 'failed',
      errorCode: 'browser_client_page_navigation_invalid'
    })
    // Duplicate restorePage against an unretired freed page must fail conflict without dropping it.
    const beforeInventory = executor.snapshotPageInventory()
    await expect(
      executor.handle(
        createRestoreCommand({ pageHostGeneration: 8 }, 'https://example.com/other'),
        signal
      )
    ).resolves.toEqual({
      status: 'failed',
      errorCode: 'browser_client_page_generation_conflict'
    })
    expect(renderer.mountPage).not.toHaveBeenCalled()
    expect(executor.hostsPage('page-a')).toBe(true)
    expect(executor.snapshotPageInventory()).toEqual(beforeInventory)
  })

  it('aborts in-flight wakes on beginAuthorityTransition and awaits in-flight wakes in close()', async () => {
    const { executor, renderer } = trackHarness()
    const signal = new AbortController().signal
    let mountSettled = false
    let releaseMount!: () => void
    renderer.mountPage = vi.fn(
      () =>
        new Promise<{ webContentsId: number }>((resolve) => {
          releaseMount = () => {
            mountSettled = true
            resolve({ webContentsId: 41 })
          }
        })
    )

    await expect(executor.handle(createRestoreCommand(), signal)).resolves.toEqual({
      status: 'completed'
    })
    const wakePromise = wakeBrowserClientPage('page-a')
    await vi.waitFor(() => expect(renderer.mountPage).toHaveBeenCalledTimes(1))
    try {
      executor.beginAuthorityTransition()
      // New wakes are refused while transitioning.
      await expect(wakeBrowserClientPage('page-a')).resolves.toBe(false)

      const closePromise = executor.close()
      let closedYet = false
      void closePromise.then(() => {
        closedYet = true
      })
      await Promise.resolve()
      expect(closedYet).toBe(false)

      releaseMount()
      await closePromise
      expect(mountSettled).toBe(true)
      await expect(wakePromise).resolves.toBe(false)
    } finally {
      releaseMount()
    }
  })

  it('falls back to reopening the saved URL when browser.goto fails after waking with skipReopen', async () => {
    const { executor, dependencies } = trackHarness()
    const signal = new AbortController().signal
    dependencies.executeAutomation = vi.fn(async () => {
      throw new Error('goto_aborted_before_navigation')
    })

    await expect(executor.handle(createRestoreCommand(), signal)).resolves.toEqual({
      status: 'completed'
    })

    const failedGoto = await executor.handle(
      {
        ...createCommand('navigate', { commandSequence: 2 }),
        commandId: 'goto-fail',
        command: {
          type: 'automation',
          method: 'browser.goto',
          params: { url: 'https://example.com/target' }
        }
      },
      signal
    )
    expect(failedGoto.status).toBe('failed')
    expect(dependencies.routeWebContents.navigateGuest).toHaveBeenCalledWith(
      expect.anything(),
      'https://example.com/restored'
    )
  })

  it('reports wake as true when a view wake joins an active reopen navigation', async () => {
    const { executor, dependencies } = trackHarness()
    const signal = new AbortController().signal
    let finishReopen!: () => void
    dependencies.routeWebContents.navigateGuest = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finishReopen = () => resolve(true)
        })
    )

    await expect(executor.handle(createRestoreCommand(), signal)).resolves.toEqual({
      status: 'completed'
    })

    const automationPromise = executor.handle(
      {
        ...createCommand('navigate', { commandSequence: 2 }),
        commandId: 'auto-reopen',
        command: { type: 'automation', method: 'browser.eval', params: { expression: '1' } }
      },
      signal
    )
    await vi.waitFor(() =>
      expect(dependencies.routeWebContents.navigateGuest).toHaveBeenCalledTimes(1)
    )

    // Page already left `freed`, but `reopening` is still in flight; view wake must still return true.
    await expect(wakeBrowserClientPage('page-a')).resolves.toBe(true)

    finishReopen()
    await expect(automationPromise).resolves.toEqual({
      status: 'completed',
      value: { clicked: true }
    })
  })

  it('fails document-dependent automation when reopen navigation fails and keeps page retryable', async () => {
    const { executor, renderer, dependencies } = trackHarness()
    const signal = new AbortController().signal
    let attempts = 0
    dependencies.routeWebContents.navigateGuest = vi.fn(async () => {
      attempts += 1
      return attempts > 1
    })
    dependencies.executeAutomation = vi.fn(async () => ({ clicked: true }))

    await expect(executor.handle(createRestoreCommand(), signal)).resolves.toEqual({
      status: 'completed'
    })

    const failed = await executor.handle(
      {
        ...createCommand('navigate', { commandSequence: 2 }),
        commandId: 'eval-fail',
        command: { type: 'automation', method: 'browser.eval', params: { expression: '1' } }
      },
      signal
    )
    expect(failed).toEqual({
      status: 'failed',
      errorCode: 'browser_client_page_navigation_failed'
    })
    expect(dependencies.executeAutomation).not.toHaveBeenCalled()
    expect(executor.hostsPage('page-a')).toBe(true)

    // Page was re-parked cleanly and succeeds on retry.
    const retried = await executor.handle(
      {
        ...createCommand('navigate', { commandSequence: 3 }),
        commandId: 'eval-retry',
        command: { type: 'automation', method: 'browser.eval', params: { expression: '1' } }
      },
      signal
    )
    expect(retried).toEqual({ status: 'completed', value: { clicked: true } })
    expect(renderer.mountPage).toHaveBeenCalledTimes(2)
  })

  it('refuses to retire a newer live page when waking a freed page with an older execution host key', async () => {
    const { executor, renderer, dependencies } = trackHarness()
    const signal = new AbortController().signal
    const originalRetain = dependencies.retainNetworkRoute
    dependencies.retainNetworkRoute = vi.fn(async (key, routeSignal) => {
      const route = await originalRetain(key, routeSignal)
      return { ...route, key, executionHostIdentity: 'shared-host-identity' }
    })

    // Lazily restore page-a on older key execution-host-a.
    await expect(executor.handle(createRestoreCommand(), signal)).resolves.toEqual({
      status: 'completed'
    })
    // Create a live page-b on newer key execution-host-b sharing the same executionHostIdentity.
    await expect(
      executor.handle(
        createCommand('createPage', {
          browserPageId: 'page-b',
          pageHostGeneration: 1,
          commandId: 'create-b',
          command: {
            type: 'createPage',
            browserProfileId: 'profile-a',
            executionHostKey: 'execution-host-b'
          }
        }),
        signal
      )
    ).resolves.toEqual({ status: 'completed' })
    expect(executor.hasPage('page-b', 1)).toBe(true)
    expect(renderer.mountPage).toHaveBeenCalledTimes(1)

    // Waking page-a must fail as stale and leave newer live page-b untouched.
    await expect(wakeBrowserClientPage('page-a')).resolves.toBe(false)
    expect(executor.hasPage('page-b', 1)).toBe(true)
    expect(renderer.retirePage).not.toHaveBeenCalled()
  })

  it('keeps admission slot reserved while dropFreedPage awaits retirement', async () => {
    let rejectRetiring!: (error: Error) => void
    const retiring = new Promise<void>((_resolve, reject) => {
      rejectRetiring = reject
    })
    const freed: FreedPage = { ...createFreedPageFromRestore(createRestoreCommand()), retiring }
    const freedPages = new Map<string, FreedPage>([['page-a', freed]])
    const droppingPages = new Map<string, FreedPage>()
    const failedPages = new Map()

    const dropPromise = dropFreedPage('page-a', freedPages, droppingPages, failedPages)
    expect(freedPages.has('page-a')).toBe(false)
    expect(droppingPages.has('page-a')).toBe(true)
    expect(() =>
      assertBrowserClientPageAdmission([freedPages, droppingPages, failedPages], 1, 'page-b')
    ).toThrow('browser_client_page_capacity')

    rejectRetiring(new Error('retire_failed'))
    await expect(dropPromise).rejects.toThrow('retire_failed')
    expect(droppingPages.size).toBe(0)
    expect(failedPages.has('page-a')).toBe(true)
    expect(() =>
      assertBrowserClientPageAdmission([freedPages, droppingPages, failedPages], 1, 'page-b')
    ).toThrow('browser_client_page_capacity')
  })

  it('honors abort signal while a freed page wake waits on pending retirement', async () => {
    const { dependencies } = trackHarness()
    let resolveRetiring!: () => void
    const retiring = new Promise<void>((resolve) => {
      resolveRetiring = resolve
    })
    const freed: FreedPage = { ...createFreedPageFromRestore(createRestoreCommand()), retiring }
    const freedPages = new Map<string, FreedPage>([['page-a', freed]])
    const controller = new AbortController()
    const wake = recreateFreedBrowserClientPage({
      browserPageId: 'page-a',
      freed,
      freedPages,
      pages: new Map(),
      failedPages: new Map(),
      dependencies,
      authority: {
        authorityConnectionIdentity: 'conn-a',
        pairingAuthorityConnectionIdentity: 'conn-a',
        legacyAuthorityConnectionIdentity: 'conn-a'
      },
      signal: controller.signal,
      assertAvailable: () => {},
      retireSupersededExecutionHostPages: async () => {}
    })

    controller.abort()
    await expect(wake).rejects.toThrow('browser_client_page_command_aborted')
    // Freed entry remains recoverable for a future wake.
    expect(freedPages.get('page-a')).toBe(freed)
    resolveRetiring()
  })

  it('keeps the reopen barrier intact when an invalid navigate command is rejected mid-reopen', async () => {
    const { executor, dependencies } = trackHarness()
    const signal = new AbortController().signal
    const events: string[] = []
    let finishReopen!: () => void
    dependencies.routeWebContents.navigateGuest = vi.fn(async () => {
      events.push('reopen-start')
      await new Promise<void>((resolve) => {
        finishReopen = resolve
      })
      events.push('reopen-end')
      return true
    })
    dependencies.executeAutomation = vi.fn(async () => {
      events.push('eval')
      return { clicked: true }
    })

    await expect(executor.handle(createRestoreCommand(), signal)).resolves.toEqual({
      status: 'completed'
    })
    await expect(wakeBrowserClientPage('page-a')).resolves.toBe(true)
    await vi.waitFor(() => expect(events).toEqual(['reopen-start']))

    // Invalid navigate must fail without clearing the in-flight reopen barrier.
    await expect(
      executor.handle(
        createCommand('navigate', {
          commandSequence: 2,
          command: { type: 'navigate', url: 'file:///etc/passwd' }
        }),
        signal
      )
    ).resolves.toEqual({
      status: 'failed',
      errorCode: 'browser_client_page_navigation_invalid'
    })

    const evalPromise = executor.handle(
      {
        ...createCommand('navigate', { commandSequence: 3 }),
        commandId: 'eval-after-bad-nav',
        command: { type: 'automation', method: 'browser.eval', params: { expression: '1' } }
      },
      signal
    )
    // Drain a full event-loop turn past waitWaking() so eval would have executed if barrier broke.
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
    expect(events).toEqual(['reopen-start'])

    finishReopen()
    await expect(evalPromise).resolves.toEqual({ status: 'completed', value: { clicked: true } })
    expect(events).toEqual(['reopen-start', 'reopen-end', 'eval'])
  })

  it('prevents a joined view-wake reopen failure from rolling back an explicit browser.goto', async () => {
    const { executor, renderer, dependencies } = trackHarness()
    const signal = new AbortController().signal
    let releaseMount!: () => void
    renderer.mountPage = vi.fn(
      () =>
        new Promise<{ webContentsId: number }>((resolve) => {
          releaseMount = () => resolve({ webContentsId: 41 })
        })
    )
    let failJoinedReopen!: () => void
    dependencies.routeWebContents.navigateGuest = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          failJoinedReopen = () => resolve(false)
        })
    )

    await expect(executor.handle(createRestoreCommand(), signal)).resolves.toEqual({
      status: 'completed'
    })

    const gotoPromise = executor.handle(
      {
        ...createCommand('navigate', { commandSequence: 2 }),
        commandId: 'goto-joined',
        command: {
          type: 'automation',
          method: 'browser.goto',
          params: { url: 'https://example.com/explicit' }
        }
      },
      signal
    )
    await vi.waitFor(() => expect(renderer.mountPage).toHaveBeenCalledTimes(1))
    let viewWake!: Promise<boolean>
    try {
      // View wake joins the in-flight mount and sets needsReopen=true.
      viewWake = wakeBrowserClientPage('page-a')
    } finally {
      releaseMount()
    }
    await expect(gotoPromise).resolves.toEqual({ status: 'completed', value: { clicked: true } })
    await expect(viewWake).resolves.toBe(true)

    // Joined saved-URL reopen now fails (e.g. aborted by browser.goto); live page must stay intact.
    await vi.waitFor(() =>
      expect(dependencies.routeWebContents.navigateGuest).toHaveBeenCalledTimes(1)
    )
    failJoinedReopen()
    await new Promise<void>((resolve) => setTimeout(resolve, 0))

    expect(executor.hasPage('page-a', 7)).toBe(true)
    expect(renderer.retirePage).not.toHaveBeenCalled()
  })

  it('refuses to park a live guest whose URL cannot be reopened via route navigation (e.g. chrome-extension://)', () => {
    const { dependencies } = trackHarness()
    const pages = new Map()
    const freedPages = new Map<string, FreedPage>()
    const failedPages = new Map()
    const cleanupPage = vi.fn(async () => {})
    const emptyGetPageState = Buffer.from([4, 0, 0, 0, 30, 0, 0, 0]).toString('base64')
    const guest = {
      id: 99,
      getURL: () => 'chrome-extension://eiaeiblijfjekdanodkjadfinkhbfgcd/options.html',
      navigationHistory: {
        getActiveIndex: () => 0,
        getEntryAtIndex: () => ({
          url: 'chrome-extension://eiaeiblijfjekdanodkjadfinkhbfgcd/options.html',
          pageState: emptyGetPageState
        })
      },
      once: vi.fn()
    }
    const page = {
      registration: {
        partition: 'persist:test',
        browserPageId: 'page-ext',
        pageHostGeneration: 1,
        rendererWebContentsId: 1,
        webContentsId: 99
      },
      inventory: createFreedPageFromRestore(createRestoreCommand()).inventory,
      createEvent: createCommand('createPage')
    }
    pages.set('page-ext', page)

    const committed = commitFreedLivePage({
      browserPageId: 'page-ext',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test passes a minimal live page stub to verify early URL refusal before retirement.
      page: page as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test passes a minimal Electron.WebContents stub.
      guest: guest as never,
      pages,
      freedPages,
      failedPages,
      dependencies,
      cleanupPage
    })

    expect(committed).toBe(false)
    expect(pages.has('page-ext')).toBe(true)
    expect(freedPages.has('page-ext')).toBe(false)
    expect(cleanupPage).not.toHaveBeenCalled()
  })
})
