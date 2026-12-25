// A teammate's browser tab commands in a shared agent's Home read and move their own list alone, as
// a paired computer's read and move a server's: the owner's tabs, selection and window never move.
// Through the real dispatcher, runtime and browser registry; the host's engine and the computer
// hosting a page are the only stand-ins.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chatTabCommandsSettled } from '../../runtime/terminal/layout/session-layout-apply.test-fixture'
import { setRuntimeBrowserCommandsFactory } from '../../runtime/browser/installation/runtime-browser-commands-factory'
import { rig, settleTeammateRig } from './teammate-tabs.test-support'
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
