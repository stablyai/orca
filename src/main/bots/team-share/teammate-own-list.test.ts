// One file so these suites load the runtime once instead of once each.
import { z } from 'zod'
import { afterEach, expect, it, describe, vi } from 'vitest'
import { resolveTabListTarget } from '../../runtime/session-tabs/person/person-workspace-target'
import { personWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import { TEAMMATE_HOMES_SESSION_PARTITION as TEAM } from '#shared/workspace-session/teammate-homes-session-partition'
import { ownerWindowProbe } from './owner-window-probe.test-support'
import {
  OTHER,
  rig,
  SCOPE,
  settleTeammateRig,
  TEAMMATE,
  B,
  C,
  O,
  sessions,
  Tabs
} from './teammate-tabs.test-support'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  configureRemoteAiVaultSessionDelete,
  removeAiVaultSessionPathPermanently
} from '../../ai-vault/deletion/ai-vault-remote-delete-registry'
import { botHomeFolder } from '../workspaces/bot-home'
import { moveBotFolderToTrash } from '../workspaces/bot-home-removal'
import type { TabListPerson } from './teammate-rules'
import { chatTabCommandsSettled } from '../../runtime/terminal/layout/session-layout-apply.test-fixture'
import {
  startTerminalsOnTheHost,
  bothTerminals,
  openTerminal,
  type Rig
} from './teammate-terminals.test-support'
import { TEAMMATE_HOME_FIRST_WAIT_MS, teammateHomeFirstSettled } from './teammate-home-first'
import { hostSnapshotAffirmsWorktreeContents } from '#shared/remote-runtime/session-graph/host-session-snapshot-authority'
import {
  CLIENT_NAVIGATION_PUBLICATION_EPOCH_SUFFIX,
  UNPUBLISHED_WORKTREE_PUBLICATION_EPOCH
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  answerTeammateViewCall,
  setTeammateViewHost
} from '../../runtime/environments/teammate-view/teammate-view-channel'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { DEFAULT_RPC_DISPATCH_CONFIG } from '../../runtime/rpc/methods/eager-rpc-method-registry'
import { withTeamSharingOn } from './team-sharing-switch.test-fixture'
import { setRuntimeBrowserCommandsFactory } from '../../runtime/browser/installation/runtime-browser-commands-factory'
import {
  hostPagesOnTheCallersComputer,
  openPage,
  ownersSide,
  servePagesHeadless,
  servePagesWithEngine
} from './teammate-browser-pages.test-support'
import { createPtyIpcSession } from '../../ipc/pty/session'
import type { PtyRendererDelivery } from '../../runtime/terminal/pty/pty-host-bindings'
import { wirePtyIpcSession } from '../../ipc/pty/delivery/wire-session'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'

describe('teammate own workspace', () => {
  // A teammate's own list in a shared agent's Home is a host workspace of its own, saved in the
  // teammates' partition. Through the real runtime, store and record store.
  afterEach(settleTeammateRig)

  it("routes only a teammate's own Home calls to their list, and the owner's never reach its partition", async () => {
    const r = await rig({ home: 'other', firstOpen: true })
    const bots = r.profile.getBots()
    const K = personWorkspaceKey({ folderWorkspaceId: r.home.slice('folder:'.length), ...TEAMMATE })

    expect(resolveTabListTarget(bots, r.home, SCOPE)).toEqual({ home: r.home, list: K })
    for (const scope of [undefined, { kind: 'owner' as const }, { ...SCOPE, botId: 'bot-2' }]) {
      expect(resolveTabListTarget(bots, r.home, scope)).toEqual({ home: r.home, list: r.home })
    }
    // A worker's workspace keeps one shared list.
    expect(resolveTabListTarget(bots, r.workspace, SCOPE)).toEqual({
      home: r.workspace,
      list: r.workspace
    })
    expect(resolveTabListTarget(bots, r.home, { ...SCOPE, ...OTHER }).list).not.toBe(K)

    await r.create('owner-desk', `id:${r.home}`)
    await r.list('owner-desk', `id:${r.home}`)
    expect(r.profile.getWorkspaceSessionHostIds()).toEqual(['local'])
    expect(r.profile.parts.sessions.hasWorkspaceSessionHost(TEAM)).toBe(false)
  })

  it("keeps a write to a teammate's list off the owner's window, desktop, phones and saved layout", async () => {
    const r = await rig({ home: 'other' })
    const K = personWorkspaceKey({ folderWorkspaceId: r.home.slice('folder:'.length), ...TEAMMATE })
    const probe = ownerWindowProbe(r.runtime, r.profile, r.home)
    try {
      const before = await probe.ownerState()
      const applied = await r.runtime.parts.layout.applyLayoutCommand({
        type: 'openBrowserTab',
        workspace: K,
        browserTabId: 'browser-1'
      })

      expect(applied).toMatchObject({ ok: true })
      expect(r.profile.getWorkspaceSession(TEAM).unifiedTabs?.[K]).toHaveLength(1)
      expect(probe.relays).toEqual([])
      expect(await probe.ownerState()).toBe(before)
    } finally {
      probe.close()
    }
  })
})

describe('teammate view tabs', () => {
  // Anyone on a shared agent watches anyone's tab list in its Home, live. Watching writes nothing to any
  // list, any device's focus or the owner's read marks; closing a tab in a watched list is its one write.
  // Through the real dispatcher, runtime, chat host and record store.
  afterEach(settleTeammateRig)

  const MATE = { accountId: TEAMMATE.accountId }

  type Rig = Awaited<ReturnType<typeof rig>>

  /** A watched read or close of `person`'s list; refused with no list to answer from. */
  const watched = (r: Rig, method: string, person: TabListPerson) =>
    r.send('mate-desk', method, {
      worktree: `id:${r.workspace}`,
      tabId: `agent-session:${O}`,
      reason: 'user',
      person
    })
  const REFUSED = { ok: false, error: { message: 'unknown_tab_list_person' } }

  it('refuses to read or close the list of someone the agent isn’t shared with', async () => {
    const r = await rig()
    await r.reveal('owner-desk', O)
    const owner = await r.ownerView()
    for (const method of ['session.tabs.list', 'session.tabs.close']) {
      expect(await watched(r, method, { accountId: 'usr_stranger' })).toMatchObject(REFUSED)
    }
    await chatTabCommandsSettled()
    expect(await r.ownerView()).toBe(owner)
  })

  it('refuses the list of someone who declined the share', async () => {
    const r = await rig()
    const bot = r.runtime.parts.bots.records.list()[0]!
    r.profile.saveBot({
      ...bot,
      shares: bot.shares?.map((share) =>
        share.kind === 'account' && share.accountId === OTHER.accountId
          ? { ...share, declinedAt: 2 }
          : share
      )
    })
    expect(await watched(r, 'session.tabs.list', { accountId: OTHER.accountId })).toMatchObject(
      REFUSED
    )
    expect(await watched(r, 'session.tabs.list', MATE)).toMatchObject({ ok: true })
  })

  describe('another person’s chats in a watched list', () => {
    it('keeps teammates scoped to their own workspace and refuses targeting another teammate or the owner', async () => {
      const r = await rig()
      startTerminalsOnTheHost(r)
      await r.reveal('owner-desk', O)
      await r.reveal('other-desk', C)
      const homeDir = r.profile.getFolderWorkspace(r.folderId)!.folderPath
      await writeFile(join(homeDir, 'notes.md'), '# hello\n')
      const ownerBefore = await r.ownerView()
      const otherBefore = sessions(await r.list('other-desk'))
      const worktree = `id:${r.workspace}`
      const otherKey = personWorkspaceKey({ folderWorkspaceId: r.folderId, ...OTHER })

      for (const target of [{ accountId: OTHER.accountId }, 'owner' as const]) {
        expect(
          await r.send('mate-desk', 'session.tabs.createTerminal', { worktree, person: target })
        ).toMatchObject({ ok: false, error: { code: 'forbidden' } })
        expect(
          await r.send('mate-desk', 'session.tabs.openFile', {
            worktree,
            person: target,
            relativePath: 'notes.md'
          })
        ).toMatchObject({ ok: false, error: { code: 'forbidden' } })
        expect(
          await r.send('mate-desk', 'session.tabs.setTabProps', {
            worktree,
            person: target,
            tabId: `agent-session:${C}`,
            customTitle: 'Hijacked'
          })
        ).toMatchObject({ ok: false, error: { code: 'forbidden' } })
        expect(
          await r.send('mate-desk', 'session.tabs.move', {
            worktree,
            person: target,
            kind: 'reorder',
            tabId: `agent-session:${C}`,
            targetGroupId: 'g-1',
            tabOrder: [`agent-session:${C}`]
          })
        ).toMatchObject({ ok: false, error: { code: 'forbidden' } })
        expect(
          await r.send('mate-desk', 'session.tabs.activate', {
            worktree,
            person: target,
            tabId: `agent-session:${C}`,
            navigation: 'caller'
          })
        ).toMatchObject({ ok: false, error: { code: 'forbidden' } })
        expect(
          await r.send('mate-desk', 'session.tabs.updatePaneLayout', {
            worktree,
            person: target,
            tabId: `agent-session:${C}`,
            root: null
          })
        ).toMatchObject({ ok: false, error: { code: 'forbidden' } })
        expect(
          await r.send('mate-desk', 'session.tabs.movePaneToNewTab', {
            worktree,
            person: target,
            sourceTabId: 'tab-1',
            targetTabId: 'tab-2',
            leafId: 'leaf-1'
          })
        ).toMatchObject({ ok: false, error: { code: 'forbidden' } })
      }

      // Also refuse raw `id:person:...` smuggling without `params.person`.
      expect(
        await r.send('mate-desk', 'session.tabs.setTabProps', {
          worktree: `id:${otherKey}`,
          tabId: `agent-session:${C}`,
          customTitle: 'Smuggled'
        })
      ).toMatchObject({ ok: false, error: { code: 'forbidden' } })

      await chatTabCommandsSettled()
      expect(await r.ownerView()).toBe(ownerBefore)
      expect(sessions(await r.list('other-desk'))).toEqual(otherBefore)
    })
  })
})

/** Holds the chat host's next start, and so a Home being made, until `unstick`. */
function stickChatHost(r: Awaited<ReturnType<typeof rig>>) {
  const { chatHost } = r.runtime.parts
  const install = chatHost.ensureStructuredAgentSessionHost.bind(chatHost)
  let unstick = (): void => {}
  const stuck = new Promise<void>((resolve) => (unstick = resolve))
  const opening = vi
    .spyOn(chatHost, 'ensureStructuredAgentSessionHost')
    .mockImplementationOnce(async () => {
      await stuck
      return install()
    })
  return { opening, unstick }
}

describe('teammate home first', () => {
  // A teammate's own list in their agent's Home is never published empty: their Home is in it, selected,
  // on every first read, so their computer's empty-workspace terminal seeder never fires. Through the
  // real dispatcher, runtime, chat host and record store.
  withTeamSharingOn()

  afterEach(settleTeammateRig)

  type Rig = Awaited<ReturnType<typeof rig>>

  /** The frame is the Home alone, selected. A teammate's computer seeds a terminal only into a frame
   *  with no tabs (`shouldBootstrapInitialWebRuntimeTerminal`), so this one never seeds. */
  function expectHomeSelected(frame: Tabs, home: string | null): void {
    expect(home).not.toBeNull()
    expect(frame.tabs.map((tab) => tab.sessionId ?? tab.id)).toEqual([home])
    expect(frame.activeTabId).toBe(frame.tabs[0]?.id)
  }

  const terminalsOf = (r: Rig) =>
    [...r.runtime.parts.records.ptysById.keys()].length +
    (r.runtime.parts.tabs.mobileSessionTabsByWorktree.get(r.listOf())?.tabs ?? []).filter(
      (tab) => tab.type === 'terminal'
    ).length

  it('opens one Home for a teammate’s devices reading at once', async () => {
    const r = await rig({ firstOpen: true })
    const [desk, phone] = await Promise.all([
      r.list('mate-desk'),
      r.list('mate-phone', undefined, undefined, 'mobile')
    ])

    expectHomeSelected(desk, r.homeOf())
    expect(phone.tabs.map((tab) => tab.sessionId)).toEqual([r.homeOf()])
    expect(r.mine().chats).toEqual([r.homeOf()])
  })

  it('keeps the list of a teammate who already had tabs as it was: nothing added, nothing selected', async () => {
    const r = await rig()
    await r.reveal('mate-desk', C)
    const before = r.mine()

    await r.list('mate-desk')

    expect(r.mine()).toEqual(before)
    expect(r.homeOf()).toBeNull()
  })

  it('joins the in-flight open on retry after timeout and withholds authority until Home lands', async () => {
    const r = await rig({ firstOpen: true })
    const ownerBefore = await r.ownerView()
    const assertEnabled = vi.spyOn(r.runtime.parts.bots.records, 'assertEnabled')
    const { unstick } = stickChatHost(r)
    try {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const first = r.list('mate-desk')
      await vi.advanceTimersByTimeAsync(TEAMMATE_HOME_FIRST_WAIT_MS)
      vi.useRealTimers()

      const timedOut = await first
      expect(timedOut.tabs).toEqual([])
      expect(timedOut.publicationEpoch).toBe(
        `${UNPUBLISHED_WORKTREE_PUBLICATION_EPOCH}${CLIENT_NAVIGATION_PUBLICATION_EPOCH_SUFFIX}`
      )
      expect(hostSnapshotAffirmsWorktreeContents(timedOut)).toBe(false)

      // The settle path stays pending while the timed-out open is still running.
      let settled = false
      const settling = teammateHomeFirstSettled(r.runtime).then(() => {
        settled = true
      })

      // Retry while the first open is still in-flight: must join it, never start a second open.
      const retry = r.list('mate-desk')
      await Promise.resolve()
      await Promise.resolve()
      expect(settled).toBe(false)
      expect(assertEnabled).toHaveBeenCalledTimes(1)

      unstick()
      expectHomeSelected(await retry, r.homeOf())
      await settling
      expect(settled).toBe(true)
      expect(assertEnabled).toHaveBeenCalledTimes(1)
      expect(terminalsOf(r)).toBe(0)
      await chatTabCommandsSettled()
      expect(await r.ownerView()).toBe(ownerBefore)
    } finally {
      vi.useRealTimers()
      unstick()
      await teammateHomeFirstSettled(r.runtime)
    }
  })

  it('loads an older saved empty teammate list as authoritative empty without opening Home', async () => {
    const r = await rig()
    const ownerBefore = await r.ownerView()
    const frame = await r.list('mate-desk')
    expect(frame.tabs).toEqual([])
    expect(hostSnapshotAffirmsWorktreeContents(frame)).toBe(true)
    expect(r.homeOf()).toBeNull()
    expect(await r.ownerView()).toBe(ownerBefore)
  })
})

describe('someone else’s view of a teammate’s workspace', () => {
  // Looking at a teammate's workspace shows their Home Chat and never writes their saved tabs.
  withTeamSharingOn()

  afterEach(async () => {
    setTeammateViewHost(null)
    await settleTeammateRig()
  })

  /** Calls as the owner viewing the teammate's list. */
  function viewOf(r: Awaited<ReturnType<typeof rig>>) {
    const K = r.listOf()
    setTeammateViewHost({
      runtime: r.runtime,
      dispatcher: new RpcDispatcher({ runtime: r.runtime, ...DEFAULT_RPC_DISPATCH_CONFIG })
    })
    return async (method: string, params: object = { worktree: `id:${K}` }) => {
      const answer = await answerTeammateViewCall(
        { selector: `teammate-view:${K}`, method, params },
        true
      )
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true })
      return answer.ok ? answer.result : undefined
    }
  }

  it('shows a Home Chat none of their tabs holds, and leaves their saved tabs as they were', async () => {
    const r = await rig({ firstOpen: true })
    const view = viewOf(r)
    const saved = () => JSON.stringify(r.profile.getWorkspaceSession(TEAM))

    // Never opened: an empty list the viewer may trust, and no Home made by looking.
    const unopened = Tabs.parse(await view('session.tabs.list'))
    expect(unopened.tabs).toEqual([])
    expect(hostSnapshotAffirmsWorktreeContents(unopened)).toBe(true)
    expect(r.homeOf()).toBeNull()

    await r.list('mate-desk')
    const home = r.homeOf()
    // Seen open first: their close of the real tab must not hide the row that stands in for it.
    expect(sessions(Tabs.parse(await view('session.tabs.list')))).toEqual([home])
    await r.call('mate-desk', 'session.tabs.close', {
      worktree: `id:${r.home}`,
      tabId: `agent-session:${home}`,
      reason: 'user'
    })
    await chatTabCommandsSettled()
    const before = saved()
    expect(r.mineSaved()).toEqual([])

    expect(sessions(Tabs.parse(await view('session.tabs.list')))).toEqual([home])
    await view('session.tabs.activate', {
      worktree: `id:${r.listOf()}`,
      tabId: `agent-session:${home}`
    })
    await chatTabCommandsSettled()

    expect(saved()).toBe(before)
    expect(r.mine().chats).toEqual([])
  })

  it('moves their tabs for a viewer whose list also shows the Home', async () => {
    const r = await rig({ firstOpen: true })
    const view = viewOf(r)
    await r.list('mate-desk')
    const home = `agent-session:${r.homeOf()}`
    await r.reveal('mate-desk', B)
    await r.reveal('mate-desk', C)
    await r.call('mate-desk', 'session.tabs.close', {
      worktree: `id:${r.home}`,
      tabId: home,
      reason: 'user'
    })
    await chatTabCommandsSettled()
    const order = async () =>
      z
        .looseObject({
          tabGroups: z.array(z.looseObject({ id: z.string(), tabOrder: z.array(z.string()) }))
        })
        .parse(await view('session.tabs.list')).tabGroups[0]!
    const tab = (sessionId: string) => `agent-session:${sessionId}`
    const { id: targetGroupId, tabOrder } = await order()
    expect(tabOrder).toEqual([home, tab(B), tab(C)])
    const move = { worktree: `id:${r.listOf()}`, targetGroupId }

    await view('session.tabs.move', {
      ...move,
      kind: 'reorder',
      tabId: tab(C),
      tabOrder: [home, tab(C), tab(B)]
    })
    expect((await order()).tabOrder).toEqual([home, tab(C), tab(B)])

    await view('session.tabs.move', {
      ...move,
      kind: 'split',
      tabId: tab(C),
      splitDirection: 'right'
    })
    expect((await order()).tabOrder).toEqual([home, tab(B)])
    await view('session.tabs.move', { ...move, kind: 'move-to-group', tabId: tab(C), index: 1 })
    expect((await order()).tabOrder).toEqual([home, tab(C), tab(B)])
    expect(r.mine().chats).not.toContain(r.homeOf())
  })

  it('opens their Home, selected, on a first visit after the viewer opened a chat there', async () => {
    const r = await rig({ firstOpen: true })
    await viewOf(r)('agentSession.reveal', { sessionId: O, navigation: 'caller' })
    await chatTabCommandsSettled()
    expect(r.mine().chats).toEqual([O])
    expect(r.homeOf()).toBeNull()

    const first = await r.list('mate-desk')

    const home = r.homeOf()
    expect(home).not.toBeNull()
    expect(sessions(first).sort()).toEqual([O, home].sort())
    expect(first.activeTabId).toBe(`agent-session:${home}`)
  })

  it('opens their Home, selected, when the viewer opens a chat there while it is being made', async () => {
    const r = await rig({ firstOpen: true })
    const { opening, unstick } = stickChatHost(r)
    try {
      const first = r.list('mate-desk')
      await vi.waitFor(() => expect(opening).toHaveBeenCalled())
      await viewOf(r)('agentSession.reveal', { sessionId: O, navigation: 'caller' })
      expect(r.mine().chats).toEqual([O])
      expect(r.homeOf()).toBeNull()
      unstick()
      await first
      await teammateHomeFirstSettled(r.runtime)

      const frame = await r.list('mate-desk')
      const home = r.homeOf()
      expect(sessions(frame).sort()).toEqual([O, home].sort())
      expect(frame.activeTabId).toBe(`agent-session:${home}`)
    } finally {
      unstick()
      await teammateHomeFirstSettled(r.runtime)
    }
  })
})

describe('teammate browser tabs', () => {
  // A teammate's browser tab commands in a shared agent's Home read and move their own list alone, as
  // a paired computer's read and move a server's: the owner's tabs, selection and window never move.
  // Through the real dispatcher, runtime and browser registry; the host's engine and the computer
  // hosting a page are the only stand-ins.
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
      const getBots = vi.spyOn(r.runtime.parts.host.store!, 'getBots').mockReturnValue([])
      const current = await answer('mate-desk', 'browser.tabCurrent', {})
      expect(current).not.toContain('owner-engine')
      expect(current).toBe('browser_no_tab')
      // Only this one: the rig's own mocks keep its runtime off the agent programs on PATH.
      getBots.mockRestore()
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
})

describe('teammate terminals', () => {
  // A teammate's own terminals in a shared agent's Home: their workspace-wide acts take their own list,
  // and nothing their terminals do (bells, finished agents, sizes) reaches the owner. Through the real
  // dispatcher, runtime and record store; the host's PTY daemon is the only stand-in.
  afterEach(settleTeammateRig)

  const live = (r: Rig, ptyId: string) =>
    r.runtime.parts.records.ptysById.get(ptyId)?.connected === true

  it('stops or closes all of a Home’s terminals in the caller’s own list alone', async () => {
    const r = await rig()
    const { owners, mates } = await bothTerminals(r)
    const worktree = `id:${r.workspace}`
    const probe = ownerWindowProbe(r.runtime, r.profile, r.home, { ownerPtyIds: [owners.ptyId] })
    try {
      const before = await probe.ownerState()
      // Sleeping the whole workspace stays the owner's.
      expect(await r.send('mate-desk', 'worktree.sleep', { worktree })).toMatchObject({ ok: false })
      await r.call('mate-desk', 'terminal.stop', { worktree })
      await chatTabCommandsSettled()
      expect(live(r, mates.ptyId)).toBe(false)
      expect(live(r, owners.ptyId)).toBe(true)
      expect(await probe.ownerState()).toBe(before)

      const again = await openTerminal(r, 'mate-desk')
      await chatTabCommandsSettled()
      expect(await r.call('mate-desk', 'terminal.closeAll', { worktree })).toMatchObject({
        closed: 1,
        stopped: 1
      })
      await chatTabCommandsSettled()
      expect(live(r, again.ptyId)).toBe(false)
      expect(live(r, owners.ptyId)).toBe(true)
      expect((await r.list('mate-desk')).tabs).toEqual([])
      expect(await probe.ownerState()).toBe(before)
    } finally {
      probe.close()
    }

    // The owner's closes the host's list alone, as before.
    const matesLast = await openTerminal(r, 'mate-desk')
    await chatTabCommandsSettled()
    await r.call('owner-desk', 'terminal.closeAll', { worktree })
    expect(live(r, owners.ptyId)).toBe(false)
    expect(live(r, matesLast.ptyId)).toBe(true)
  })

  it('ends every person’s terminals in a deleted bot’s folder that Windows holds, and changes nothing else', async () => {
    const r = await rig({ home: 'other' })
    startTerminalsOnTheHost(r)
    const inHome = [
      await openTerminal(r, 'owner-desk', r.home),
      await openTerminal(r, 'mate-desk', r.home),
      await openTerminal(r, 'other-desk', r.home)
    ]
    const elsewhere = await openTerminal(r, 'owner-desk', r.workspace)
    await chatTabCommandsSettled()
    const bot = r.profile.getBots()[0]!
    await mkdir(botHomeFolder(bot), { recursive: true })
    const runs = () => inHome.filter(({ ptyId }) => live(r, ptyId)).length
    const tries: number[] = []
    configureRemoteAiVaultSessionDelete({
      removePath: async () => {
        tries.push(runs())
        throw new Error('EBUSY')
      }
    })
    const notices = vi.spyOn(r.runtime.parts.workspaces, 'notifyWorkspaceSleep')
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { value: 'win32' })
    try {
      await expect(moveBotFolderToTrash(r.runtime, bot)).rejects.toThrow()
    } finally {
      Object.defineProperty(process, 'platform', platform)
      configureRemoteAiVaultSessionDelete({ removePath: removeAiVaultSessionPathPermanently })
    }
    expect(tries).toEqual([3, 0])
    expect(live(r, elsewhere.ptyId)).toBe(true)
    // Not asleep: its next message starts an agent, and a terminal opens there again.
    expect(notices).not.toHaveBeenCalled()
    expect(live(r, (await openTerminal(r, 'owner-desk', r.home)).ptyId)).toBe(true)
  })
})

describe('teammate window pty delivery', () => {
  // A teammate's terminal beside the owner's open window: the terminal layer's raw channels to the
  // renderer (output, spawn, exit, its requests) never carry it, by the window guard's rule; the
  afterEach(settleTeammateRig)

  /** The owner's renderer as the PTY layer reaches it: every channel it is sent, by terminal. */
  function ownersRenderer() {
    const sent: string[] = []
    const window = {
      isDestroyed: () => false,
      isFocused: () => true,
      isVisible: () => true,
      isMinimized: () => false,
      webContents: {
        id: 1,
        isDestroyed: () => false,
        send: (channel: string, payload: { id?: string; ptyId?: string }) =>
          sent.push(`${channel} ${payload.id ?? payload.ptyId}`),
        on: () => {},
        removeListener: () => {}
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: delivery reads only these members.
    const session = createPtyIpcSession({ mainWindow: window as unknown as PtyRendererDelivery })
    wirePtyIpcSession(session)
    session.ptyWindowHolders.getDefaultSlot()!.dispatcherReady = true
    return { session, sent }
  }

  async function deliver(session: ReturnType<typeof ownersRenderer>['session'], ptyId: string) {
    session.sendPtySpawnedToRenderer(ptyId)
    session.acceptPtyDataForRenderer({ id: ptyId, data: 'hello\r\n' }, 7)
    session.flushPendingData()
    session.sendModelRestoreNeededMarker(ptyId, 'hidden-drop', 7)
    session.sendPtyExitToRenderer({ id: ptyId, code: 0 })
  }

  it("sends the owner's renderer nothing of a teammate's terminal, and the owner's terminal as before", async () => {
    const r = await rig()
    const { owners, mates } = await bothTerminals(r)
    const probe = ownerWindowProbe(r.runtime, r.profile, r.home)
    try {
      const owner = ownersRenderer()
      await deliver(owner.session, owners.ptyId)
      const teammate = ownersRenderer()
      await deliver(teammate.session, mates.ptyId)
      expect(await teammate.session.requestSerializedBuffer(mates.ptyId)).toBeNull()

      expect(teammate.sent).toEqual([])
      expect(owner.sent).toEqual([
        `pty:spawned ${owners.ptyId}`,
        `pty:data ${owners.ptyId}`,
        `pty:modelRestoreNeeded ${owners.ptyId}`,
        `pty:exit ${owners.ptyId}`
      ])
    } finally {
      probe.close()
    }
  })

  it("knows a teammate's terminal by its id once its record is gone, and with no window guard", async () => {
    const r = await rig()
    const { mates } = await bothTerminals(r)
    const probe = ownerWindowProbe(r.runtime, r.profile, r.home)
    const teammate = ownersRenderer()
    try {
      const records = r.runtime.parts.records.ptysById
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime's record table is a Map.
      ;(records as Map<string, unknown>).delete(mates.ptyId)
      await deliver(teammate.session, mates.ptyId)
    } finally {
      probe.close()
    }
    await deliver(teammate.session, mates.ptyId)
    expect(teammate.sent).toEqual([])
  })
})

describe('teammate window boundary', () => {
  // A teammate's own workspace beside the owner's open window: its tab acts run headless, as on a
  // paired server, and the window guard keeps every relay about it from the owner. Real runtime and store.
  afterEach(settleTeammateRig)

  const FILE = '/home/notes.md'
  const LEAF = '0f8fad5b-d9cb-469f-a165-70867728950e'

  const terminalTab = (id: string, worktreeId: string, sortOrder: number) => ({
    id,
    ptyId: null,
    worktreeId,
    title: `Terminal ${sortOrder + 1}`,
    customTitle: null,
    color: null,
    sortOrder,
    createdAt: sortOrder + 1
  })

  /** The owner's window open on the host, and a teammate's workspace holding two saved terminals. */
  async function besideOwnerWindow() {
    const r = await rig({ home: 'other' })
    const K = personWorkspaceKey({ folderWorkspaceId: r.home.slice('folder:'.length), ...TEAMMATE })
    const LEAF_A = '0f8fad5b-d9cb-469f-a165-708677289501'
    const LEAF_B = LEAF
    r.profile.parts.sessionSnapshots.setWorkspaceSession(
      {
        ...getDefaultWorkspaceSession(),
        tabsByWorktree: { [K]: [terminalTab('tab-a', K, 0), terminalTab('tab-b', K, 1)] },
        terminalLayoutsByTabId: {
          'tab-a': {
            root: { type: 'leaf', leafId: LEAF_A },
            activeLeafId: LEAF_A,
            expandedLeafId: null
          },
          'tab-b': {
            root: { type: 'leaf', leafId: LEAF_B },
            activeLeafId: LEAF_B,
            expandedLeafId: null
          }
        },
        openFilesByWorktree: {
          [K]: [{ filePath: FILE, relativePath: 'notes.md', worktreeId: K, language: 'markdown' }]
        },
        unifiedTabs: {
          [K]: [
            {
              id: 'tab-a',
              entityId: 'tab-a',
              groupId: 'g-1',
              worktreeId: K,
              contentType: 'terminal',
              label: 'Terminal 1',
              customLabel: null,
              color: null,
              sortOrder: 0,
              createdAt: 1
            },
            {
              id: 'tab-b',
              entityId: 'tab-b',
              groupId: 'g-1',
              worktreeId: K,
              contentType: 'terminal',
              label: 'Terminal 2',
              customLabel: null,
              color: null,
              sortOrder: 1,
              createdAt: 2
            },
            {
              id: FILE,
              entityId: FILE,
              groupId: 'g-1',
              worktreeId: K,
              contentType: 'editor',
              label: 'notes.md',
              customLabel: null,
              color: null,
              sortOrder: 2,
              createdAt: 3
            }
          ]
        },
        tabGroups: {
          [K]: [
            { id: 'g-1', worktreeId: K, activeTabId: 'tab-a', tabOrder: ['tab-a', 'tab-b', FILE] }
          ]
        },
        tabGroupLayouts: { [K]: { type: 'leaf', groupId: 'g-1' } },
        activeGroupIdByWorktree: { [K]: 'g-1' },
        activeTabIdByWorktree: { [K]: 'tab-a' }
      },
      TEAM
    )
    const probe = ownerWindowProbe(r.runtime, r.profile, r.home)
    r.runtime.parts.graph.attachWindow(1)
    r.runtime.parts.window.graphAuthority.status = 'ready'
    const saved = () => r.profile.getWorkspaceSession(TEAM).tabsByWorktree[K] ?? []
    return { r, K, probe, saved, before: await probe.ownerState() }
  }

  it("refuses a relay to the owner's window that names a teammate's workspace, and forwards the owner's", async () => {
    const { r, K, probe } = await besideOwnerWindow()
    try {
      const notifier = r.runtime.parts.window.notifier!
      expect(() => notifier.createTerminal(K, {})).toThrow(/window_relay_refused: createTerminal/)
      expect(() => notifier.renameTerminal('tab-a', 'x', K)).toThrow(/window_relay_refused/)
      // A fact the window mirrors is dropped, not thrown.
      notifier.workspaceSleepChanged({ worktreeId: K, phase: 'started' })
      const desktop = getRuntimeDesktopSurface()
      expect(() =>
        desktop.sendToWindow(1, 'terminal:requestTabMount', { worktreeId: K, tabId: 'tab-a' })
      ).toThrow(/window_relay_refused/)
      expect(probe.relays).toEqual([])

      notifier.createTerminal(r.home, {})
      notifier.renameTerminal('owner-tab', 'x', r.home)
      notifier.workspaceSleepChanged({ worktreeId: r.home, phase: 'started' })
      desktop.sendToWindow(1, 'terminal:requestTabMount', {
        worktreeId: r.home,
        tabId: 'owner-tab'
      })
      expect(probe.relays.map((relay) => relay.name)).toEqual([
        'createTerminal',
        'renameTerminal',
        'workspaceSleepChanged',
        'sendToWindow:terminal:requestTabMount'
      ])
    } finally {
      probe.close()
    }
  })

  it("keeps a teammate's live tabs, files included, through the owner's window graph", async () => {
    const { r, K, probe } = await besideOwnerWindow()
    try {
      await r.runtime.parts.tabs.listMobileSessionTabs(`id:${K}`)
      const live = r.runtime.parts.tabs.mobileSessionTabsByWorktree.get(K)
      expect(live?.tabs.some((tab) => tab.type !== 'terminal')).toBe(true)

      await r.runtime.parts.graph.syncWindowGraph(1, {
        tabs: [],
        leaves: [],
        mobileSessionTabs: []
      })
      // Read before anything hydrates it again from the saved partition.
      expect(r.runtime.parts.tabs.mobileSessionTabsByWorktree.get(K)?.tabs).toEqual(live?.tabs)
    } finally {
      probe.close()
    }
  })
})
