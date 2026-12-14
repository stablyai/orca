// A teammate's browser tab commands in a shared agent's Home read and move their own list alone, as
// a paired computer's read and move a server's: the owner's tabs, selection and window never move.
// Through the real dispatcher, runtime and browser registry; the host's engine and the computer
// hosting a page are the only stand-ins.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { chatTabCommandsSettled } from '../../runtime/terminal/layout/session-layout-apply.test-fixture'
import { getRuntimeBrowserPageRegistry } from '../../runtime/browser/client-pages/runtime-browser-page-registry'
import { setRuntimeBrowserCommandsFactory } from '../../runtime/browser/installation/runtime-browser-commands-factory'
import { rig, settleTeammateRig, TEAMMATE } from './teammate-tabs.test-support'
import { personWorkspaceKey } from '../../../shared/workspace/identity/person-workspace-key'
import { RuntimeBrowserCommands } from '../../runtime/browser/commands/browser-commands'
import { RuntimeBrowserCommandTargets } from '../../runtime/browser/commands/browser-command-targets'
import { getBrowserHostLeaseRegistry } from '../../runtime/browser-host/leases/browser-host-lease-registry-instance'
import { BROWSER_HOST_WEBVIEW_CAPABILITY } from '../../runtime/browser-host/leases/browser-host-capability-selection'

const personWorkspaceKeyOf = (r: { workspace: string }) =>
  personWorkspaceKey({ folderWorkspaceId: r.workspace.slice('folder:'.length), ...TEAMMATE })
import {
  hostPagesOnTheCallersComputer,
  openPage,
  ownersSide,
  servePagesHeadless,
  servePagesWithEngine
} from './teammate-browser-pages.test-support'

/** An RPC call's params, as a client sends them. */
type CallParams = Readonly<Record<string, unknown>>

afterEach(async () => {
  setRuntimeBrowserCommandsFactory(null)
  await settleTeammateRig()
})

it('lists a teammate’s own pages in their agent’s Home, as a paired computer lists the server’s', async () => {
  servePagesHeadless()
  const r = await rig()
  hostPagesOnTheCallersComputer(r)
  const ownersPage = await openPage(r, 'owner-desk')
  const matesPage = await openPage(r, 'mate-desk')
  const TabList = z.object({
    tabs: z.array(z.looseObject({ browserPageId: z.string(), worktreeId: z.string() }))
  })
  const listed = async (deviceId: string) =>
    TabList.parse(await r.call(deviceId, 'browser.tabList', { worktree: `id:${r.workspace}` })).tabs
  // Every paired computer of the owner's, the one that hosts nothing too, lists the server's pages.
  for (const device of ['owner-desk', 'owner-phone']) {
    expect((await listed(device)).map((tab) => tab.browserPageId)).toEqual([ownersPage])
  }
  // The teammate lists their own list's, named by the Home.
  expect((await listed('mate-desk')).map((tab) => [tab.browserPageId, tab.worktreeId])).toEqual([
    [matesPage, r.workspace]
  ])
})

// A paired computer's current tab is the server's selection in the list it reads, which browser
// commands move (switch, an activating create) and never its own tab pick. A teammate's is their own
// list's, moved the same way; the owner's selection, lists and window never move.
describe('a teammate’s browser selection in their agent’s Home', () => {
  async function homeWithPages() {
    servePagesHeadless()
    const r = await rig()
    hostPagesOnTheCallersComputer(r)
    const ownersPage = await openPage(r, 'owner-desk')
    const worktree = `id:${r.workspace}`
    const create = async (activate: boolean) =>
      z.object({ browserPageId: z.string() }).parse(
        await r.call('mate-desk', 'browser.tabCreate', {
          worktree,
          url: 'about:blank',
          activate,
          placement: { kind: 'client', browserHostClientId: 'mate-desk-host' }
        })
      ).browserPageId
    const matesPages = [await create(false), await create(false)]
    await chatTabCommandsSettled()
    const answer = (deviceId: string, method: string, params: CallParams = {}) =>
      r.call(deviceId, method, { worktree, ...params }).then(
        (result) => JSON.stringify(result),
        (error: unknown) => String(error)
      )
    const current = async (deviceId: string) => {
      const result = await answer(deviceId, 'browser.tabCurrent')
      return result.match(/"browserPageId":"([^"]+)"/)?.[1] ?? result.match(/"code":"(\w+)"/)?.[1]
    }
    // With the host's own selection, which unscoped commands follow.
    const owners = async () =>
      JSON.stringify([
        await current('owner-desk'),
        await answer('owner-desk', 'browser.tabList'),
        await ownersSide(r),
        getRuntimeBrowserPageRegistry(r.runtime)
          .everyPage()
          .filter((page) => page.active)
          .map((page) => page.browserPageId)
      ])
    expect(await current('owner-desk')).toBe(ownersPage)
    // Nothing selected yet, as in a server workspace no command has selected a page in.
    expect(await current('mate-desk')).toBe('browser_no_tab')
    return { r, matesPages, create, answer, current, owners, ownersBefore: await owners() }
  }

  it('switches by the index of their own list, and that page is their current one', async () => {
    const { matesPages, answer, current, owners, ownersBefore } = await homeWithPages()
    expect(await answer('mate-desk', 'browser.tabSwitch', { index: 1 })).toContain(matesPages[1])
    await chatTabCommandsSettled()
    expect(await current('mate-desk')).toBe(matesPages[1])
    expect(await owners()).toBe(ownersBefore)
  })

  it('switches to a page of their own list it names, and that page is their current one', async () => {
    const { matesPages, answer, current, owners, ownersBefore } = await homeWithPages()
    expect(await answer('mate-desk', 'browser.tabSwitch', { page: matesPages[0] })).toContain(
      matesPages[0]
    )
    await chatTabCommandsSettled()
    expect(await current('mate-desk')).toBe(matesPages[0])
    expect(await owners()).toBe(ownersBefore)
  })

  it('makes a page they open activated their current one', async () => {
    const { create, current, owners, ownersBefore } = await homeWithPages()
    const opened = await create(true)
    await chatTabCommandsSettled()
    expect(await current('mate-desk')).toBe(opened)
    expect(await owners()).toBe(ownersBefore)
  })

  it('answers for the notes of their current page as a desktop does for its own', async () => {
    const { matesPages, answer, owners, ownersBefore } = await homeWithPages()
    await answer('mate-desk', 'browser.tabSwitch', { index: 0 })
    await chatTabCommandsSettled()
    const notes = await answer('mate-desk', 'browser.tabAnnotations')
    expect(notes).toContain('browser_annotations_unavailable')
    expect(notes).toContain(matesPages[0])
    expect(await owners()).toBe(ownersBefore)
  })
})

// A teammate's tab commands land in their own list however they are sent (any index or page, no
// workspace), and that list holds no engine tab or window page: the owner's never move.
describe('a teammate’s tab commands never reach the owner’s tabs', () => {
  async function homeWithEngine(matesPages: number) {
    let home = ''
    const engineSelected = servePagesWithEngine(() => home)
    const r = await rig()
    home = r.workspace
    hostPagesOnTheCallersComputer(r)
    const opened: string[] = []
    for (let i = 0; i < matesPages; i++) {
      opened.push(await openPage(r, 'mate-desk'))
    }
    await chatTabCommandsSettled()
    const worktree = `id:${r.workspace}`
    const answer = (deviceId: string, method: string, params: CallParams) =>
      r.call(deviceId, method, params).then(
        (result) => JSON.stringify(result),
        (error: unknown) => String(error).match(/"code":"(\w+)"/)?.[1] ?? String(error)
      )
    const owners = async () =>
      JSON.stringify([
        engineSelected(),
        await answer('owner-desk', 'browser.tabList', { worktree }),
        await answer('owner-desk', 'browser.tabCurrent', { worktree }),
        await ownersSide(r)
      ])
    const before = await owners()
    expect(before).toContain('owner-engine-1')
    expect(engineSelected()).toBe('owner-engine-0')
    return { r, opened, worktree, answer, owners, before }
  }

  it('lists, reads and switches nothing of the engine’s when they have no pages', async () => {
    const { worktree, answer, owners, before } = await homeWithEngine(0)
    expect(await answer('mate-desk', 'browser.tabList', { worktree })).toBe('{"tabs":[]}')
    expect(await answer('mate-desk', 'browser.tabCurrent', { worktree })).toBe('browser_no_tab')
    expect(await answer('mate-desk', 'browser.tabSwitch', { worktree, index: 1 })).toBe(
      'browser_tab_not_found'
    )
    expect(await owners()).toBe(before)
  })

  it('switches to no index past their list, nor to an engine tab it names', async () => {
    const { worktree, answer, owners, before, opened } = await homeWithEngine(1)
    expect(await answer('mate-desk', 'browser.tabSwitch', { worktree, index: 1 })).toBe(
      'browser_tab_not_found'
    )
    expect(
      await answer('mate-desk', 'browser.tabSwitch', { worktree, page: 'owner-engine-1' })
    ).toBe('browser_tab_not_found')
    expect(await answer('mate-desk', 'browser.tabSwitch', { worktree, index: 0 })).toContain(
      opened[0]
    )
    expect(await owners()).toBe(before)
  })

  it('reads their own list when they name no workspace', async () => {
    const { r, answer, owners, before, opened } = await homeWithEngine(1)
    expect(await answer('mate-desk', 'browser.tabList', {})).toBe(
      await answer('mate-desk', 'browser.tabList', { worktree: `id:${r.workspace}` })
    )
    expect(await answer('mate-desk', 'browser.tabList', {})).toContain(opened[0])
    expect(await answer('mate-desk', 'browser.tabCurrent', {})).toContain(opened[0])
    expect(await owners()).toBe(before)
  })

  it('never switches with focus, which every screen shows', async () => {
    const { worktree, answer, owners, before } = await homeWithEngine(1)
    expect(
      await answer('mate-desk', 'browser.tabSwitch', { worktree, index: 0, focus: true })
    ).toBe('forbidden')
    expect(await owners()).toBe(before)
  })

  it('shows a page of their own list, and its profile, at its index there', async () => {
    const { worktree, answer, owners, before, opened } = await homeWithEngine(1)
    for (const params of [{ page: opened[0] }, { worktree, page: opened[0] }]) {
      expect(JSON.parse(await answer('mate-desk', 'browser.tabShow', params)).tab).toMatchObject({
        browserPageId: opened[0],
        index: 0
      })
      expect(JSON.parse(await answer('mate-desk', 'browser.tabProfileShow', params))).toMatchObject(
        { browserPageId: opened[0], profileId: 'default' }
      )
    }
    expect(await owners()).toBe(before)
  })

  it('reads the notes of the page they name, not their current one', async () => {
    const { r, worktree, answer, owners, before, opened } = await homeWithEngine(2)
    await answer('mate-desk', 'browser.tabSwitch', { worktree, index: 0 })
    const notes = await r
      .call('mate-desk', 'browser.tabAnnotations', { worktree, page: opened[1] })
      .then(JSON.stringify, String)
    expect(notes).toContain('browser_annotations_unavailable')
    expect(notes).toContain(opened[1])
    expect(await owners()).toBe(before)
  })

  it('redraws their own list when they switch', async () => {
    const { r, worktree, answer, owners, before } = await homeWithEngine(2)
    const matesFrames = await r.subscribe('mate-phone')
    const framesBefore = matesFrames.length
    await answer('mate-desk', 'browser.tabSwitch', { worktree, index: 1 })
    await chatTabCommandsSettled()
    expect(matesFrames.length).toBeGreaterThan(framesBefore)
    expect(await owners()).toBe(before)
  })

  it('has no current page, never the owner’s, when their list cannot be found', async () => {
    const { r, answer, owners, before } = await homeWithEngine(1)
    vi.spyOn(r.runtime['store']!, 'getBots').mockReturnValue([])
    const current = await answer('mate-desk', 'browser.tabCurrent', {})
    expect(current).not.toContain('owner-engine')
    expect(current).toBe('browser_no_tab')
    vi.restoreAllMocks()
    expect(await owners()).toBe(before)
  })
})

// A teammate's browser runs on their own computer: what they open, copy or end is theirs alone, filed
// into their own list, on every host. The owner's pages, selection and live state never move.
describe('a teammate’s pages on their own computer', () => {
  async function homeWithOwnersPage(serve: () => void = servePagesHeadless) {
    serve()
    const r = await rig()
    hostPagesOnTheCallersComputer(r)
    const ownersPage = await openPage(r, 'owner-desk')
    await chatTabCommandsSettled()
    const pages = getRuntimeBrowserPageRegistry(r.runtime)
    const worktree = `id:${r.workspace}`
    const owners = async () =>
      JSON.stringify([
        pages.pagesOf(r.workspace).map((page) => [page.browserPageId, page.active]),
        pages
          .everyPage()
          .filter((page) => page.active)
          .map((page) => page.browserPageId),
        await ownersSide(r)
      ])
    const before = await owners()
    const call = (deviceId: string, method: string, params: CallParams) =>
      r.call(deviceId, method, params).then(
        (result) => JSON.stringify(result),
        (error: unknown) => String(error).match(/"code":"(\w+)"/)?.[1] ?? String(error)
      )
    const own = () =>
      pages
        .everyPage()
        .filter((page) => page.pairedDeviceId === 'mate-desk')
        .map((page) => page.browserPageId)
    expect(pages.pagesOf(r.workspace).map((page) => page.browserPageId)).toEqual([ownersPage])
    return { r, pages, worktree, owners, before, call, own }
  }

  it('lists, shows and switches their own pages on a desktop host, never by a page operation', async () => {
    const { r, worktree, call, owners, before, own } = await homeWithOwnersPage(() =>
      setRuntimeBrowserCommandsFactory((host) => new RuntimeBrowserCommands(host), {
        clientHosting: true
      })
    )
    const operations = vi.spyOn(RuntimeBrowserCommandTargets.prototype, 'withPageOperation')
    await openPage(r, 'mate-desk')
    const [matesPage] = own()
    expect(await call('mate-desk', 'browser.tabList', { worktree })).toContain(matesPage)
    expect(await call('mate-desk', 'browser.tabShow', { page: matesPage })).toContain(matesPage)
    expect(await call('mate-desk', 'browser.tabSwitch', { worktree, index: 0 })).toContain(
      matesPage
    )
    expect(await call('mate-desk', 'browser.tabCurrent', { worktree })).toContain(matesPage)
    expect(operations).not.toHaveBeenCalled()
    expect(await owners()).toBe(before)
  })

  it('opens nothing, never into the owner’s list, when their list cannot be found', async () => {
    const { r, worktree, call, owners, before, own } = await homeWithOwnersPage()
    vi.spyOn(r.runtime['store']!, 'getBots').mockReturnValue([])
    const opened = await call('mate-desk', 'browser.tabCreate', {
      worktree,
      url: 'about:blank',
      activate: true,
      placement: { kind: 'client', browserHostClientId: 'mate-desk-host' }
    })
    // Outside a list of their own, a page selected for everyone would move the owner's window.
    expect(opened).toBe('forbidden')
    expect(own()).toEqual([])
    vi.restoreAllMocks()
    expect(await owners()).toBe(before)
  })

  it('opens a link on their own computer, into their own list', async () => {
    const { r, pages, worktree, call, owners, before, own } = await homeWithOwnersPage()
    r.stream('mate-desk', 'browser.clientHost.attach', {
      authorityRuntimeId: r.runtime.getRuntimeId(),
      browserHostClientId: 'mate-desk-host',
      hostCapabilities: [BROWSER_HOST_WEBVIEW_CAPABILITY],
      pageCommandProtocolVersion: 1,
      pageInventoryProtocolVersion: 1,
      pageInventory: [],
      pageReconciliationProtocolVersion: 1
    })
    await vi.waitFor(() =>
      expect(
        getBrowserHostLeaseRegistry(r.runtime).select(undefined, [], { ofDevice: 'mate-desk' })
      ).toBeDefined()
    )
    const opened = await call('mate-desk', 'browser.openUrl', {
      url: 'https://example.com/',
      worktree
    })
    expect(own()).toHaveLength(1)
    expect(opened).toContain(own()[0])
    expect(pages.getPage(own()[0]!)).toMatchObject({
      workspaceId: personWorkspaceKeyOf(r),
      placement: { browserHostClientId: 'mate-desk-host' }
    })
    expect(await owners()).toBe(before)
  })

  it('copies their own page into another profile beside it, in their own list', async () => {
    const { r, pages, call, owners, before, own } = await homeWithOwnersPage()
    await openPage(r, 'mate-desk')
    const [source] = own()
    const cloned = JSON.parse(
      await call('mate-desk', 'browser.tabProfileClone', { page: source, profileId: 'default' })
    )
    expect(cloned).toMatchObject({ sourceBrowserPageId: source, profileId: 'default' })
    expect(own()).toEqual([source, cloned.browserPageId])
    expect(pages.getPage(cloned.browserPageId)?.workspaceId).toBe(personWorkspaceKeyOf(r))
    expect(await owners()).toBe(before)
  })

  it('ends only their own subscriptions, never the owner’s live ones', async () => {
    const { r, call } = await homeWithOwnersPage()
    let ended = false
    r.runtime.registerSubscriptionCleanup(
      'browser-client-host:owner-desk-host',
      () => {
        ended = true
      },
      'socket-owner-desk'
    )
    await call('mate-desk', 'browser.screencast.unsubscribe', {
      subscriptionId: 'browser-client-host:owner-desk-host'
    })
    expect(ended).toBe(false)
  })
})

it('reads no page of the host’s by default in a worker workspace: its current one and its notes stay unread', async () => {
  servePagesHeadless()
  const r = await rig({ home: 'other' })
  hostPagesOnTheCallersComputer(r)
  const ownersPage = await openPage(r, 'owner-desk')
  await chatTabCommandsSettled()
  const worktree = `id:${r.workspace}`
  const answer = (deviceId: string, method: string, params: CallParams) =>
    r.call(deviceId, method, params).then(
      (result) => JSON.stringify(result),
      (error: unknown) => String(error)
    )
  expect(await answer('owner-desk', 'browser.tabCurrent', { worktree })).toContain(ownersPage)
  // A page read needs the page named.
  expect(await answer('mate-desk', 'browser.tabCurrent', { worktree })).not.toContain(ownersPage)
  expect(await answer('mate-desk', 'browser.tabAnnotations', { worktree })).not.toContain(
    ownersPage
  )
})
