import { expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/synthetic', on: () => {}, isPackaged: false },
  BrowserWindow: { fromWebContents: () => null, getAllWindows: () => [] },
  WebContentsView: class {},
  clipboard: { writeText: () => {} },
  shell: { openExternal: () => {} },
  Menu: { buildFromTemplate: () => ({}) },
  screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
  ipcMain: { handle: () => {}, removeHandler: () => {}, on: () => {} },
  session: { fromPartition: () => ({}) },
  webContents: { fromId: () => null, getAllWebContents: () => [] }
}))
vi.mock('../../../browser/guest-lifecycle/manager/browser-manager', () => ({
  browserManager: {
    awaitGrabSelection: () => new Promise(() => {}),
    cancelGrabOp: () => {},
    getGuestWebContentsId: () => undefined,
    isGrabPickedElementPresent: async () => true,
    setGrabMode: async () => true
  }
}))

import { RuntimeBrowserCommands } from './browser-commands'
import { RuntimeBrowserGrab } from './browser-grab-commands'
import type { RuntimeBrowserCommandHost } from './browser-command-contracts'
import { setBrowserGrabMode } from '../../../browser/element-grab/browser-grab-mode-sequencer'

/** A guest wait that only its page's cancellation ends, like a page still loading. */
const untilCancelled = (signal: AbortSignal): Promise<void> =>
  new Promise<void>((_resolve, reject) =>
    signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })
  )

/** A saved tab whose guest is not mounted: any activation shows up as a start or an activate request. */
function dormantPageHost(woken: string[]): RuntimeBrowserCommandHost {
  const bridge = {
    getRegisteredPageWebContentsId: () => undefined,
    getRegisteredTabs: () => new Map(),
    getActivePageId: () => null,
    getRoutedPageId: () => null
  }
  const host = {
    getAgentBrowserBridge: () => bridge,
    getRuntimeBrowserPageRegistry: () => ({ getPage: () => undefined }),
    resolveWorkspaceSelector: async (selector: string) => ({ id: selector }),
    resolveBrowserWorkspace: async (selector: string) => ({ id: selector }),
    readBrowserTabBar: () => [{ browserPageId: 'page' }],
    getAuthoritativeWindowId: () => {
      woken.push('activate')
      return 1
    },
    serveBrowserTabs: {
      start: async (_worktree: string | undefined, page: string | undefined) => {
        woken.push(`start:${page}`)
        return new Promise<boolean>(() => {})
      },
      hasStartable: () => true,
      savedWorktreeOf: () => undefined,
      opened: () => {}
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: grab presence and cancel reach only the members above.
  return host as unknown as RuntimeBrowserCommandHost
}

it('answers presence for a dormant page as unknown without waking or holding it', async () => {
  const woken: string[] = []
  const commands = new RuntimeBrowserCommands(dormantPageHost(woken))
  await expect(
    commands.browserGrabPickedPresent({ page: 'page', selectionId: 'selection' })
  ).resolves.toBeNull()
  expect(woken).toEqual([])
})

it('settles the matching request held behind the page load without waiting for that load', async () => {
  const woken: string[] = []
  const commands = new RuntimeBrowserCommands(dormantPageHost(woken))
  const held = setBrowserGrabMode('page', true, () => null, untilCancelled, {
    requestId: 'request'
  })
  await expect(commands.browserGrabCancel({ page: 'page', requestId: 'request' })).resolves.toEqual(
    {
      cancelled: true
    }
  )
  await expect(held).resolves.toEqual({ ok: false, reason: 'not-ready' })
  expect(woken).toEqual([])
})

it('a cancel reaches the enable the sequencer owns while a same-ID retry waits for the page', async () => {
  const commands = new RuntimeBrowserCommands(dormantPageHost([]))
  const first = setBrowserGrabMode('page', true, () => null, untilCancelled, {
    requestId: 'retried'
  })
  const retry = commands.browserGrabSetMode({ page: 'page', enabled: true, requestId: 'retried' })

  await expect(commands.browserGrabCancel({ page: 'page', requestId: 'retried' })).resolves.toEqual(
    { cancelled: true }
  )
  await expect(first).resolves.toEqual({ ok: false, reason: 'not-ready' })
  await expect(retry).resolves.toEqual({ ok: false, reason: 'not-ready' })
})

it("an id-less wait given up mid-wait leaves a newer request's enable arming", async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guest is only passed to the mocked browser manager.
  const guest = {} as Electron.WebContents
  const grab = new RuntimeBrowserGrab(
    {
      resolveBrowserCommandTarget: async () => ({ worktreeId: 'wt', browserPageId: 'page' }),
      resolveBrowserPageWebContents: () => ({ browserPageId: 'page', webContents: guest })
    },
    { resolveClientHostedBrowserPage: async () => undefined }
  )
  const gaveUp = new AbortController()
  void grab.browserGrabAwait({ page: 'page', opId: 'stale' }, gaveUp.signal)
  await new Promise((resolve) => setTimeout(resolve, 0))
  const newer = setBrowserGrabMode('page', true, () => null, untilCancelled, {
    requestId: 'newer'
  })

  gaveUp.abort()

  await expect(grab.browserGrabCancel({ page: 'page', requestId: 'newer' })).resolves.toEqual({
    cancelled: true
  })
  await expect(newer).resolves.toEqual({ ok: false, reason: 'not-ready' })
})

it('returns a clean frame mark only for a confirmed clean disable, not for an enable or a missing guest', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only identity and lifecycle listeners are touched by grabDocumentScope.
  const guest = {
    on: () => {},
    once: () => {},
    off: () => {},
    isDestroyed: () => false
  } as unknown as Electron.WebContents
  let liveGuest: Electron.WebContents | null = guest
  const marked: string[] = []
  const grab = new RuntimeBrowserGrab(
    {
      resolveBrowserCommandTarget: async () => ({ worktreeId: 'wt', browserPageId: 'page-clean' }),
      resolveBrowserPageWebContents: () => {
        if (!liveGuest) {
          throw new Error('gone')
        }
        return { browserPageId: 'page-clean', webContents: liveGuest }
      }
    },
    { resolveClientHostedBrowserPage: async () => undefined },
    (pageId) => marked.push(pageId) + 40
  )

  await expect(grab.browserGrabSetMode({ page: 'page-clean', enabled: true })).resolves.toEqual({
    ok: true,
    clean: false
  })
  expect(marked).toEqual([])

  await expect(grab.browserGrabSetMode({ page: 'page-clean', enabled: false })).resolves.toEqual({
    ok: true,
    clean: true,
    cleanFrameMark: 41
  })
  expect(marked).toEqual(['page-clean'])

  liveGuest = null
  await expect(grab.browserGrabSetMode({ page: 'page-clean', enabled: false })).rejects.toThrow(
    'gone'
  )
  expect(marked).toEqual(['page-clean'])
})

it('serializes clean frame capture inside grab admission and returns negative ack on failure or concurrent arm', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only identity and lifecycle listeners are touched by grabDocumentScope.
  const guest = {
    on: () => {},
    once: () => {},
    off: () => {},
    isDestroyed: () => false
  } as unknown as Electron.WebContents
  let cleanSignal: AbortSignal | undefined
  let releaseClean!: (mark: number | null) => void
  let emitResult: 'hang' | 'fail' = 'hang'
  const grab = new RuntimeBrowserGrab(
    {
      resolveBrowserCommandTarget: async () => ({ worktreeId: 'wt', browserPageId: 'page-admit' }),
      resolveBrowserPageWebContents: () => ({ browserPageId: 'page-admit', webContents: guest })
    },
    { resolveClientHostedBrowserPage: async () => undefined },
    (_pageId, signal) => {
      cleanSignal = signal
      if (emitResult === 'fail') {
        return Promise.resolve(null)
      }
      return new Promise<number | null>((resolve) => {
        releaseClean = resolve
      })
    }
  )

  const disable = grab.browserGrabSetMode({
    page: 'page-admit',
    enabled: false,
    requestId: 'v1-clean'
  })
  await vi.waitFor(() => expect(cleanSignal).toBeDefined())
  expect(cleanSignal?.aborted).toBe(false)

  // Concurrent viewer arming aborts the in-flight clean capture and supersedes it before arming.
  const rearm = grab.browserGrabSetMode({
    page: 'page-admit',
    enabled: true,
    requestId: 'v2-arm'
  })
  await vi.waitFor(() => expect(cleanSignal?.aborted).toBe(true))
  releaseClean(99)

  await expect(disable).resolves.toEqual({ ok: false, reason: 'not-ready' })
  await expect(rearm).resolves.toEqual({ ok: true, clean: false })

  // Explicit clean capture failure returns a negative ack with no cleanFrameMark.
  emitResult = 'fail'
  await expect(
    grab.browserGrabSetMode({ page: 'page-admit', enabled: false, requestId: 'v1-retry' })
  ).resolves.toEqual({ ok: false, reason: 'not-ready' })
})
