// One file so these suites load the runtime once instead of once each.
import { afterEach, expect, it, vi, describe } from 'vitest'
import {
  physicalReload,
  savedIds,
  root
} from '../../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { chatTabCommandsSettled } from '../../runtime/terminal/layout/session-layout-apply.test-fixture'
import { ownerWindowProbe } from './owner-window-probe.test-support'
import {
  openTerminal,
  startTerminalsOnTheHost,
  type Rig as TerminalsRig
} from './teammate-terminals.test-support'
import { personWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import {
  B,
  C,
  O,
  OTHER,
  rig,
  sessions,
  settleTeammateRig,
  TEAMMATE,
  type Tabs
} from './teammate-tabs.test-support'
import { ownerUntouchedBy } from './owner-untouched-by.test-support'
import { z } from 'zod'
import { WindowlessChatTabs } from '../../runtime/session-tabs/chat/windowless-chat-tabs'
import { getRuntimeBrowserPageRegistry } from '../../runtime/browser/client-pages/runtime-browser-page-registry'
import { setRuntimeBrowserCommandsFactory } from '../../runtime/browser/installation/runtime-browser-commands-factory'
import {
  hostPagesOnTheCallersComputer,
  losePageHost,
  openPage,
  ownersSide,
  servePagesHeadless,
  type Rig
} from './teammate-browser-pages.test-support'
import { closeClientHostedBrowserPagesForWorktree } from '../../runtime/workspaces/removal/worktree-browser-client-page-close'
import { BROWSER_HOST_WEBVIEW_CAPABILITY } from '../../runtime/browser-host/leases/browser-host-capability-selection'
import { BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY } from '#shared/browser/client-hosting/browser-client-host-protocol'
import '../../agent-hooks/runtime/hook-status-session-tabs-republish'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setPluginHookRunner } from '../../plugins/hooks/plugin-hook-dispatch'
import { toWireWorkspaces } from './teammate-wire-workspace-values'
import { randomUUID } from 'node:crypto'
import { adoptStablePane } from '../../ipc/pty/pane/adopt-stable'
import { persistFreshPaneBinding } from '../../ipc/pty/pane/fresh-pane-binding'
import { resolveStablePaneOwner } from '../../ipc/pty/pane/stable-owner'
import { makePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../providers/pty/registry'
import type { IPtyProvider } from '../../providers/pty/provider-contract'
import { toSshExecutionHostId } from '#shared/execution-host/execution-host'
import {
  answerTeammateViewCall,
  setTeammateViewHost
} from '../../runtime/environments/teammate-view/teammate-view-channel'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { DEFAULT_RPC_DISPATCH_CONFIG } from '../../runtime/rpc/methods/eager-rpc-method-registry'
import {
  paneSessionPartition,
  TEAMMATE_HOMES_SESSION_PARTITION as TEAM
} from '#shared/workspace-session/teammate-homes-session-partition'
import { withTeamSharingOn } from './team-sharing-switch.test-fixture'

describe('teammate own tabs', () => {
  // Each person on a shared agent's host has their own tab list in its Home; every other workspace has
  // one list, shared. Through the real dispatcher, runtime, chat host and record store.
  afterEach(settleTeammateRig)

  it('keeps concurrent first messages in separate bot chats while a retry retains its own chat', async () => {
    const r = await rig()
    const start = async (device: string, newChatId?: string) => {
      const result = await r.call(
        device,
        'bots.session.start',
        { botId: TEAMMATE.botId, newChatId },
        device === 'owner-phone' ? 'mobile' : 'runtime'
      )
      return z.object({ sessionId: z.string() }).parse(result).sessionId
    }
    const empty = await start('owner-desk')
    const [phone, desk] = await Promise.all([
      start('owner-phone', 'alpha'),
      start('owner-desk', 'beta')
    ])
    expect(new Set([empty, phone, desk]).size).toBe(3)
    expect(await start('owner-desk')).toBe(empty)
    expect(await start('owner-phone', 'alpha')).toBe(phone)
    expect(await start('mate-desk', 'alpha')).not.toBe(phone)

    // Deleting the reserved chat must let the owner's retry start a fresh live chat.
    expect(await r.call('owner-desk', 'agentSession.delete', { sessionId: phone })).toMatchObject({
      outcome: 'deleted'
    })
    const replaced = await start('owner-phone', 'alpha')
    expect(replaced).not.toBe(phone)
    expect(r.host.deps.store.deletedChats.hasSession(replaced)).toBe(false)
    expect(r.host.deps.store.getConversation(replaced)).not.toBeNull()
    expect(await start('owner-phone', 'alpha')).toBe(replaced)

    // Using the reserved chat on desktop must also give the owner's retry a separate chat.
    await r.host.deps.store.updateRecord(desk, {
      kind: 'last-turn',
      lastTurn: { state: 'open', at: 1, prompt: 'desktop turn' }
    })
    const afterDesktopUse = await start('owner-desk', 'beta')
    expect(afterDesktopUse).not.toBe(desk)
    expect(await start('owner-desk', 'beta')).toBe(afterDesktopUse)
  })

  it('leaves the owner’s Home list byte-identical through a teammate’s reveal, create, close and a restore', async () => {
    const r = await rig()
    await r.reveal('owner-desk', O)
    const before = await r.ownerView()
    const probe = ownerWindowProbe(r.runtime, r.profile, r.workspace)
    const owner = await probe.ownerState()

    await r.reveal('mate-desk', C)
    const created = await r.create('mate-desk')
    await r.reveal('mate-desk', B)
    await r.closeMine(B)
    await chatTabCommandsSettled()

    // The held-mail set is host-wide; a newly attached window (the probe's) is sent it whole.
    const relays = probe.relays.filter((relay) => relay.name !== 'sleepingMailChanged')
    const ownerAfter = await probe.ownerState()
    probe.close()
    expect(relays).toEqual([])
    expect(ownerAfter).toBe(owner)
    expect(await r.ownerView()).toBe(before)
    expect(r.mine().chats).toEqual([C, created])
    expect(r.mineSaved()).toEqual([C, created])
    expect(r.host.tabs.isSessionTabVisible(created)).toBe(false)

    // A restart: the owner's list comes back as it was, and so does Mate's own.
    const fresh = await rig({ opened: await physicalReload(r) })
    expect(await fresh.hostChats()).toEqual([O])
    expect(savedIds(fresh)).toEqual([O])
    expect(sessions(await fresh.list('owner-desk'))).toEqual([O])
    expect(fresh.mine().chats).toEqual([C, created])
  })

  it('refuses a teammate’s lifecycle close naming another teammate’s own workspace', async () => {
    const r = await rig()
    startTerminalsOnTheHost(r)
    const others = await openTerminal(r, 'other-desk')
    await chatTabCommandsSettled()
    const otherK = personWorkspaceKey({
      folderWorkspaceId: r.workspace.slice('folder:'.length),
      ...OTHER
    })
    const before = JSON.stringify(await r.list('other-desk'))

    const close = await r.send('mate-desk', 'session.tabs.closeLifecycle', {
      worktree: `id:${otherK}`,
      tabId: others.id,
      reason: 'cleanup',
      publicationEpoch: (await r.list('other-desk')).publicationEpoch,
      terminal: others.terminal
    })
    await chatTabCommandsSettled()

    expect(close).toMatchObject({ ok: false, error: { code: 'forbidden' } })
    expect(JSON.stringify(await r.list('other-desk'))).toBe(before)
  })

  it('never returns to a closed tab when it opens again, after a restart too (#50219 round 1, 4; round 2, 2)', async () => {
    const r = await rig()
    await r.reveal('mate-desk', B)
    await r.reveal('mate-desk', C)
    await r.closeMine(C)
    expect(r.mine().chats).toEqual([B])
    expect(r.mineSaved()).toEqual([B])

    const fresh = await rig({ opened: await physicalReload(r) })
    expect(fresh.mine().chats).toEqual([B])
    await fresh.reveal('mate-desk', C)
    expect(fresh.mine().chats).toEqual([B, C])
  })

  it('restores the owner’s Home on a cold start a teammate’s first call begins, beside their own list', async () => {
    const r = await rig()
    await r.reveal('owner-desk', O)
    await r.reveal('mate-desk', C)

    const fresh = await rig({ opened: await physicalReload(r, { restore: false }) })
    // The teammate's list is the first call after the restart: it starts the host's restore.
    await fresh.list('mate-desk')
    expect(fresh.mine().chats).toEqual([C])
    expect(await fresh.hostChats()).toEqual([O])
    expect(sessions(await fresh.list('owner-desk'))).toEqual([O])
  })
})

describe('a Member’s own tabs', () => {
  withTeamSharingOn()

  afterEach(async () => {
    setTeammateViewHost(null)
    await settleTeammateRig()
  })

  it('shows a Member no tab of a chat they may not see, whoever opened it there, and keeps its place', async () => {
    const r = await rig({ firstOpen: true })
    vi.spyOn(r.runtime.parts.bots.records.shareRoles, 'accessOf').mockReturnValue('member')
    const frames = await r.subscribe('mate-member')
    const home = r.homeOf()!
    // The owner, looking at their workspace.
    setTeammateViewHost({
      runtime: r.runtime,
      dispatcher: new RpcDispatcher({ runtime: r.runtime, ...DEFAULT_RPC_DISPATCH_CONFIG })
    })
    const view = async (method: string, params: object) =>
      answerTeammateViewCall({ selector: `teammate-view:${r.listOf()}`, method, params }, true)
    for (const sessionId of [B, O, C]) {
      expect(await view('agentSession.reveal', { sessionId, navigation: 'caller' })).toMatchObject({
        ok: true,
        result: { ok: true }
      })
    }
    await vi.waitFor(() => expect(sessions(frames.at(-1)!)).toEqual([home, B, C]))
    expect(frames.flatMap(sessions)).not.toContain(O)
    expect(sessions(await r.list('mate-member'))).toEqual([home, B, C])

    await chatTabCommandsSettled()
    const order = async () =>
      z
        .looseObject({
          tabGroups: z.array(z.looseObject({ id: z.string(), tabOrder: z.array(z.string()) }))
        })
        .parse(await r.list('mate-member')).tabGroups[0]!
    const { id: targetGroupId, tabOrder } = await order()
    expect(tabOrder).toEqual([home, B, C].map((chat) => `agent-session:${chat}`))
    const [homeTab, tabB, tabC] = tabOrder
    await r.call('mate-member', 'session.tabs.move', {
      worktree: `id:${r.home}`,
      targetGroupId,
      kind: 'reorder',
      tabId: tabC,
      tabOrder: [homeTab, tabC, tabB]
    })
    await chatTabCommandsSettled()
    expect((await order()).tabOrder).toEqual([homeTab, tabC, tabB])
    expect(r.mine().order).toEqual([home, C, O, B])

    // With only that chat's tab left, nothing names it as the open or a recent one either.
    for (const chat of [home, B, C]) {
      await r.close('mate-member', chat)
    }
    await chatTabCommandsSettled()
    expect(r.mine().chats).toEqual([O])
    const emptied = await r.list('mate-member')
    expect(emptied).toMatchObject({ tabs: [], activeTabId: null })
    expect(JSON.stringify(emptied)).not.toContain(O)
  })

  it('refuses a Member a worker’s result from a chat they may not see', async () => {
    const r = await rig()
    vi.spyOn(r.runtime.parts.bots.records.shareRoles, 'accessOf').mockReturnValue('member')
    const result = (chat: string) =>
      r.send('mate-member', 'orchestration.workerDockResult', {
        party: `orca_session_id:${chat}`,
        dispatch: 'ctx_1'
      })
    expect(await result(O)).toMatchObject({ ok: false, error: { code: 'not_found' } })
    // Their own passes the gate; it has no such worker.
    expect(await result(B)).toMatchObject({ ok: false, error: { code: 'dispatch_not_found' } })
  })
})

describe('teammate chat tabs', () => {
  // A teammate's chat tabs live in their own workspace in a shared agent's Home: each open, close and
  // rename there leaves the owner's window, chat tabs and the chat's host tab row as they were, and a
  afterEach(settleTeammateRig)

  it('restores a teammate’s chats into their own list after a restart, never into the owner’s', async () => {
    const r = await rig()
    await r.reveal('owner-desk', O)
    await r.reveal('mate-desk', C)
    await r.reveal('mate-desk', B)

    const fresh = await rig({ opened: await physicalReload(r) })

    expect(fresh.mine().chats).toEqual([C, B])
    expect(await fresh.hostChats()).toEqual([O])
    expect([B, C].filter((id) => fresh.host.tabs.isSessionTabVisible(id))).toEqual([])
  })

  it('closes a deleted chat in a teammate’s list, the owner’s list left as it was', async () => {
    const r = await rig()
    await r.reveal('owner-desk', O)
    await r.reveal('mate-desk', C)
    await r.reveal('mate-desk', B)

    await ownerUntouchedBy(
      r,
      async () => {
        expect(await r.call('mate-desk', 'agentSession.delete', { sessionId: C })).toMatchObject({
          outcome: 'deleted'
        })
      },
      { ends: true }
    )

    expect(r.mine().chats).toEqual([B])
    expect(r.mineSaved()).toEqual([B])
  })

  it('keeps a chat closed when its save lands after the restore, as under a main-owned layout', async () => {
    const r = await rig()
    await r.reveal('mate-desk', C)
    await r.reveal('mate-desk', B)
    const fresh = await rig({ opened: await physicalReload(r, { restore: false }) })
    // Saves land later, in order, as main's layout queue applies them.
    const save = WindowlessChatTabs.prototype.change
    const held: (() => Promise<void>)[] = []
    vi.spyOn(WindowlessChatTabs.prototype, 'change').mockImplementation(function (
      this: WindowlessChatTabs,
      ...args
    ) {
      return new Promise<void>((resolve) => held.push(() => save.apply(this, args).then(resolve)))
    })

    const closing = fresh.call('mate-desk', 'agentSession.close', { sessionId: C })
    await vi.waitFor(() => expect(held).toHaveLength(1))
    await fresh.runtime.parts.chats.restoreStructuredAgentSessionTabs()
    expect(fresh.mine().chats).toEqual([B])
    for (const land of held.splice(0)) {
      await land()
    }
    await closing

    expect(fresh.mine().chats).toEqual([B])
    expect(fresh.mineSaved()).toEqual([B])
  })
})

describe('teammate own surfaces', () => {
  // A teammate's terminals, pages and files in a shared agent's Home are their own list's: each runs or
  // reads on the host, and nothing of the owner's (lists, versions, picks, the window's page) moves.
  // Through the real dispatcher, runtime, browser registry and record store; the host's PTY daemon and
  // Loaded up front: the code under test imports it lazily, and a cold load outlasts the wait.
  afterEach(async () => {
    setRuntimeBrowserCommandsFactory(null)
    await settleTeammateRig()
  })
  const tabIds = (tabs: Tabs) => tabs.tabs.map((tab) => tab.id)

  it('never brings back a teammate’s page closed while their computer was away', async () => {
    servePagesHeadless()
    const r = await rig()
    hostPagesOnTheCallersComputer(r)
    const worktree = `id:${r.workspace}`
    await openPage(r, 'owner-desk')
    const matesPage = await openPage(r, 'mate-desk')
    const page = getRuntimeBrowserPageRegistry(r.runtime).getPage(matesPage)!
    // Their computer goes away, and they close the page from their phone.
    losePageHost(r, page)
    await r.call('mate-phone', 'session.tabs.close', { worktree, tabId: matesPage, reason: 'user' })
    await chatTabCommandsSettled()
    const ownersFrames = await r.subscribe('owner-phone')
    const before = await ownersSide(r)
    const framesBefore = ownersFrames.length

    // It returns after a host restart still showing the page, as the host before the restart made it.
    const replies = r.stream('mate-desk', 'browser.clientHost.attach', {
      authorityRuntimeId: r.runtime.parts.host.getRuntimeId(),
      browserHostClientId: 'mate-desk-host',
      hostCapabilities: [
        BROWSER_HOST_WEBVIEW_CAPABILITY,
        BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY
      ],
      pageCommandProtocolVersion: 1,
      pageInventoryProtocolVersion: 1,
      pageReconciliationProtocolVersion: 1,
      pageInventory: [
        {
          authorityRuntimeId: 'host-before-restart',
          authorityEpoch: 'epoch-before-restart',
          browserHostClientId: 'mate-desk-host',
          browserHostGeneration: 1,
          browserPageId: matesPage,
          pageHostGeneration: 1,
          browserProfileId: page.browserProfileId,
          executionHostKey: page.executionHostKey,
          state: 'active',
          currentUrl: 'https://example.com/',
          workspaceId: r.workspace
        }
      ]
    })
    await vi.waitFor(() => expect(replies.length).toBeGreaterThan(0))
    await chatTabCommandsSettled()
    expect(await ownersSide(r)).toBe(before)
    expect(ownersFrames.length).toBe(framesBefore)
    expect(getRuntimeBrowserPageRegistry(r.runtime).getPage(matesPage)).toBeUndefined()
    expect(tabIds(await r.list('mate-phone'))).toEqual([])
  })

  it('never adopts a teammate’s terminal into the host’s saved layout', async () => {
    const r = await rig()
    startTerminalsOnTheHost(r)
    // The host's live terminals, as its controller lists them.
    r.runtime.parts.ptyHost.ptyController = {
      ...r.runtime.parts.ptyHost.ptyController!,
      listProcesses: async () => []
    }
    const matesTerminal = await openTerminal(r, 'mate-desk')
    await chatTabCommandsSettled()
    const before = await ownersSide(r)
    const savedBefore = JSON.stringify(
      r.runtime.parts.sessions.getWorkspaceSessionForWorktree(r.workspace)
    )
    const pty = r.runtime.parts.records.ptysById.get(matesTerminal.ptyId)!
    const [tabId, leafId] = matesTerminal.id.split('::')
    const adopt = {
      worktree: `id:${r.workspace}`,
      expectedTopologyRevision: r.runtime.parts.records.getTerminalTopologyRevision(r.workspace),
      claims: [
        {
          terminal: matesTerminal.terminal,
          ptyId: matesTerminal.ptyId,
          incarnationId: pty.incarnationId ?? 'unknown',
          tabId: tabId!,
          leafId: leafId!
        }
      ]
    }
    // Mate's computer may not write the host's layout; an older owner window may not take Mate's terminal.
    expect(await r.send('mate-desk', 'terminal.adoptOrphans', adopt)).toMatchObject({
      ok: false,
      error: { code: 'not_found' }
    })
    expect(await r.send('owner-desk', 'terminal.adoptOrphans', adopt)).toMatchObject({
      ok: false,
      error: { message: 'terminal_orphan_owner_mismatch' }
    })
    expect(
      JSON.stringify(r.runtime.parts.sessions.getWorkspaceSessionForWorktree(r.workspace))
    ).toBe(savedBefore)
    expect(await ownersSide(r)).toBe(before)
  })

  /** The teammate's computer returns still showing `page`, as `placedBy` (a host before a restart, or
   *  this one) placed it. */
  function returnWithPage(
    r: Rig,
    page: { browserPageId: string; browserProfileId: string },
    state: 'active' | 'outcomeUnknown',
    placedBy = 'host-before-restart'
  ) {
    return r.stream('mate-desk', 'browser.clientHost.attach', {
      authorityRuntimeId: r.runtime.parts.host.getRuntimeId(),
      browserHostClientId: 'mate-desk-host',
      hostCapabilities: [
        BROWSER_HOST_WEBVIEW_CAPABILITY,
        BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY
      ],
      pageCommandProtocolVersion: 1,
      pageInventoryProtocolVersion: 1,
      pageReconciliationProtocolVersion: 1,
      pageInventory: [
        {
          authorityRuntimeId: placedBy,
          authorityEpoch: 'epoch-before',
          browserHostClientId: 'mate-desk-host',
          browserHostGeneration: 1,
          browserPageId: page.browserPageId,
          pageHostGeneration: 1,
          browserProfileId: page.browserProfileId,
          executionHostKey: 'execution-before',
          state,
          currentUrl: 'https://example.com/',
          workspaceId: r.workspace
        }
      ]
    })
  }

  const HostCommand = z.object({
    result: z.looseObject({
      type: z.literal('command'),
      commandId: z.string(),
      command: z.looseObject({})
    })
  })
  const answered = new Set<string>()
  /** The returning computer does each page command the host sends it. */
  async function answerEveryCommand(r: Rig, replies: readonly unknown[]): Promise<void> {
    for (const reply of replies) {
      const parsed = HostCommand.safeParse(reply)
      if (!parsed.success || answered.has(parsed.data.result.commandId)) {
        continue
      }
      answered.add(parsed.data.result.commandId)
      const { type: _type, command: _command, ...authority } = parsed.data.result
      const { url } = z.object({ url: z.string().optional() }).parse(parsed.data.result.command)
      await r.call('mate-desk', 'browser.clientHost.commandResult', {
        ...authority,
        // A navigate answers with the URL it reached.
        result: { status: 'completed', ...(url ? { value: url } : {}) }
      })
    }
  }

  // A page restored at startup is adopted even when its computer never confirmed the create, as
  // the owner's are; one known only to their saved list needs the computer to show it.
  it.each([
    ['restored at startup', true, 'outcomeUnknown'],
    ['still only in their saved list', false, 'active']
  ] as const)(
    'adopts a teammate’s page their returning computer still shows, %s, into their own workspace alone',
    async (_case, rehydrated, state) => {
      servePagesHeadless()
      const r = await rig()
      hostPagesOnTheCallersComputer(r)
      const ownersPage = await openPage(r, 'owner-desk')
      const matesPage = await openPage(r, 'mate-desk')
      const page = getRuntimeBrowserPageRegistry(r.runtime).getPage(matesPage)!
      losePageHost(r, page)
      await chatTabCommandsSettled()
      const fresh = await rig({ opened: await physicalReload(r) })
      if (rehydrated) {
        fresh.runtime.parts.browser.rehydrateClientHostedBrowserPages()
      }
      const K = personWorkspaceKey({
        folderWorkspaceId: fresh.workspace.slice('folder:'.length),
        ...TEAMMATE
      })
      const pages = getRuntimeBrowserPageRegistry(fresh.runtime)
      // Every read of a Home whose restored pages are unreconciled re-stores the host's list at a new
      // version, so versions are left out; the rest is byte for byte.
      const owners = async () =>
        (await ownersSide(fresh)).replace(/\\*"snapshotVersion\\*":\d+/g, '')
      const before = await owners()

      const replies = returnWithPage(fresh, page, state)
      await vi.waitFor(async () => {
        await answerEveryCommand(fresh, replies)
        expect(pages.getPage(matesPage)?.placement).toMatchObject({
          kind: 'client',
          browserHostClientId: 'mate-desk-host'
        })
      })
      await chatTabCommandsSettled()
      expect(pages.getPage(matesPage)?.workspaceId).toBe(K)
      expect(pages.getPage(matesPage)?.url).toBe('https://example.com/')
      expect(await owners()).toBe(before)
      expect(pages.pagesOf(fresh.workspace).map((p) => p.browserPageId)).toEqual(
        rehydrated ? [ownersPage] : []
      )
      expect(tabIds(await fresh.list('mate-phone'))).toEqual([matesPage])
    }
  )

  it('closes a teammate’s pages with the Home they were opened in when it is removed', async () => {
    servePagesHeadless()
    const r = await rig()
    hostPagesOnTheCallersComputer(r)
    const K = personWorkspaceKey({
      folderWorkspaceId: r.workspace.slice('folder:'.length),
      ...TEAMMATE
    })
    const pages = getRuntimeBrowserPageRegistry(r.runtime)
    await openPage(r, 'owner-desk')
    await openPage(r, 'mate-desk')
    await chatTabCommandsSettled()
    expect(pages.pagesOf(K)).toHaveLength(1)

    closeClientHostedBrowserPagesForWorktree(r.runtime, r.runtime.parts.browser, r.workspace)
    await chatTabCommandsSettled()
    // Nothing is left for a reused path to bring back, in either list.
    expect(pages.everyPage()).toEqual([])
    expect(r.runtime.parts.tabs.mobileSessionTabsByWorktree.get(K)?.tabs ?? []).toEqual([])
  })
})

describe('teammate wire workspaces', () => {
  // A teammate's own workspace goes out as its Home only where an answer names a workspace: an id field
  // or a map keyed by workspace. Free text that happens to spell a person key goes out as written.
  afterEach(async () => {
    setPluginHookRunner(null)
    await settleTeammateRig()
  })

  const K = personWorkspaceKey({ folderWorkspaceId: 'home-folder', ...TEAMMATE })
  const HOME = 'folder:home-folder'

  it('reads a teammate a file whose content is exactly a person key as it is written', async () => {
    const r = await rig()
    const theirs = personWorkspaceKey({
      folderWorkspaceId: r.workspace.slice('folder:'.length),
      ...TEAMMATE
    })
    await writeFile(join(root, 'key.txt'), theirs)

    const read = await r.call('mate-desk', 'files.read', {
      worktree: `id:${r.workspace}`,
      relativePath: 'key.txt'
    })

    expect(read).toMatchObject({ content: theirs, byteLength: Buffer.byteLength(theirs) })
  })

  it('maps workspace-id fields and workspace-keyed maps, and no other string or key', () => {
    const reply = {
      worktreeId: K,
      worktree: K,
      homeWorkspaceId: K,
      worktreeIds: [K],
      tabsByWorktree: { [K]: [{ title: K }] },
      unifiedTabs: { [K]: [] },
      content: K,
      name: K,
      labels: { [K]: K },
      ptyId: `${K}@@serve-1`
    }

    expect(toWireWorkspaces(reply)).toEqual({
      worktreeId: HOME,
      worktree: HOME,
      homeWorkspaceId: HOME,
      worktreeIds: [HOME],
      tabsByWorktree: { [HOME]: [{ title: K }] },
      unifiedTabs: { [HOME]: [] },
      content: K,
      name: K,
      labels: { [K]: K },
      ptyId: `${K}@@serve-1`
    })
    const untouched = { content: K, rows: [{ name: K }] }
    expect(toWireWorkspaces(untouched)).toBe(untouched)
  })
})

describe('teammate terminal restart adoption', () => {
  // A teammate's saved terminal in a shared agent's Home is adopted again after the host restarts, from the
  // owner's teammate view and from the teammate's own paired client, while its process still runs. Through
  // the real dispatcher, runtime, record store and stable-pane adoption; the host's PTY daemon is the only
  // stand-in.
  withTeamSharingOn()

  const priorProvider = getLocalPtyProvider()
  afterEach(async () => {
    setTeammateViewHost(null)
    setLocalPtyProvider(priorProvider)
    await settleTeammateRig()
  })

  /** The host after a restart: the daemon still runs every terminal it ran before, and each pane is
   *  adopted as the desktop adopts it. Returns the ids each new process was started under. */
  function restartedHost(r: TerminalsRig, daemonSessions: ReadonlyMap<string, string>): string[] {
    const started: string[] = []
    startTerminalsOnTheHost(r)
    const controller = r.runtime.parts.ptyHost.ptyController!
    r.runtime.parts.ptyHost.setPtyController({
      ...controller,
      spawn: async (args) => {
        const spawned = await controller.spawn!(args)
        started.push(spawned.id)
        return spawned
      },
      adoptStablePane: (args) => adoptStablePane(r.runtime, r.profile, args)
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: adoption only attaches by id.
    setLocalPtyProvider({
      spawn: async (options: { sessionId?: string; attachOnly?: boolean }) => {
        const incarnationId = options.sessionId && daemonSessions.get(options.sessionId)
        if (!options.attachOnly || !incarnationId) {
          throw new Error(`unexpected spawn: ${JSON.stringify(options)}`)
        }
        return { id: options.sessionId, incarnationId, isReattach: true }
      }
    } as unknown as IPtyProvider)
    return started
  }

  const savedLeaf = (r: TerminalsRig, tabId: string, partition?: string) =>
    r.profile.getWorkspaceSession(partition).terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId

  const tabIds = (tabs: { tabs: { id: string }[] }) => tabs.tabs.map((tab) => tab.id)

  const Activated = z.looseObject({ ok: z.literal(true) })

  it.each(['paired client', 'owner view'] as const)(
    'adopts a teammate’s saved terminal after a host restart, from the %s',
    async (from) => {
      const r = await rig()
      startTerminalsOnTheHost(r)
      const owners = await openTerminal(r, 'owner-desk')
      const mates = await openTerminal(r, 'mate-desk')
      await chatTabCommandsSettled()
      const K = personWorkspaceKey({
        folderWorkspaceId: r.home.slice('folder:'.length),
        ...TEAMMATE
      })
      const [matesTab, matesLeaf] = mates.id.split('::')
      const [ownersTab, ownersLeaf] = owners.id.split('::')
      const daemon = new Map([
        [mates.ptyId, randomUUID()],
        [owners.ptyId, randomUUID()]
      ])
      // Old data: each binding saved by the unchanged spawn save, as builds before this fix saved it.
      for (const [worktreeId, tabId, leafId, ptyId] of [
        [K, matesTab, matesLeaf, mates.ptyId],
        [r.home, ownersTab, ownersLeaf, owners.ptyId]
      ]) {
        const binding = {
          worktreeId: worktreeId!,
          tabId: tabId!,
          leafId: leafId!,
          ptyId: ptyId!,
          incarnationId: daemon.get(ptyId!)
        }
        expect(
          await persistFreshPaneBinding(r.profile, binding, null, {
            ptyId: ptyId!,
            incarnationIds: []
          })
        ).toBe(true)
      }
      // The teammate's in their partition, the owner's in `local`.
      expect(Object.values(savedLeaf(r, matesTab!, TEAM) ?? {})).toEqual([mates.ptyId])
      expect(savedLeaf(r, matesTab!)).toBeUndefined()
      expect(Object.values(savedLeaf(r, ownersTab!) ?? {})).toEqual([owners.ptyId])
      const ownersListBefore = tabIds(await r.list('owner-desk', `id:${r.home}`))

      const fresh = await rig({ opened: await physicalReload(r) })
      const started = restartedHost(fresh, daemon)
      expect(fresh.runtime.parts.records.ptysById.get(mates.ptyId)).toBeUndefined()

      if (from === 'paired client') {
        await fresh.call('mate-desk', 'session.tabs.activate', {
          worktree: `id:${fresh.home}`,
          tabId: mates.id
        })
      } else {
        setTeammateViewHost({
          runtime: fresh.runtime,
          dispatcher: new RpcDispatcher({ runtime: fresh.runtime, ...DEFAULT_RPC_DISPATCH_CONFIG })
        })
        const answer = await answerTeammateViewCall(
          {
            selector: `teammate-view:${K}`,
            method: 'session.tabs.activate',
            params: { worktree: `id:${K}`, tabId: mates.id }
          },
          true
        )
        expect(Activated.safeParse(answer).success, JSON.stringify(answer)).toBe(true)
      }
      await chatTabCommandsSettled()

      // The process that ran before the restart, not a new one.
      expect(fresh.runtime.parts.records.ptysById.get(mates.ptyId)).toMatchObject({
        worktreeId: K,
        connected: true
      })
      expect(started).toEqual([])
      expect(Object.values(savedLeaf(fresh, matesTab!, TEAM) ?? {})).toEqual([mates.ptyId])
      expect(savedLeaf(fresh, matesTab!)).toBeUndefined()
      // Its live process alone names its owner, as a cleared saved binding leaves it.
      expect(
        resolveStablePaneOwner(
          fresh.runtime,
          undefined,
          makePaneKey(matesTab!, matesLeaf!),
          K,
          null
        )
      ).toMatchObject({ ptyId: mates.ptyId })

      // The owner's own terminal adopts as before, and their list is untouched.
      await fresh.call('owner-desk', 'session.tabs.activate', {
        worktree: `id:${fresh.home}`,
        tabId: owners.id
      })
      await chatTabCommandsSettled()
      expect(fresh.runtime.parts.records.ptysById.get(owners.ptyId)).toMatchObject({
        worktreeId: fresh.home,
        connected: true
      })
      expect(started).toEqual([])
      expect(Object.values(savedLeaf(fresh, ownersTab!) ?? {})).toEqual([owners.ptyId])
      expect(tabIds(await fresh.list('owner-desk', `id:${fresh.home}`))).toEqual(ownersListBefore)
    }
  )

  it('keeps every other pane in the partition it was read from before, local or SSH', () => {
    for (const worktreeId of ['folder:f1', 'repo-1::/w', 'person:not-a-key']) {
      for (const connectionId of [null, undefined, '', 'conn-1']) {
        expect(paneSessionPartition(worktreeId, connectionId)).toBe(
          connectionId ? toSshExecutionHostId(connectionId) : undefined
        )
      }
    }
    expect(
      paneSessionPartition(personWorkspaceKey({ folderWorkspaceId: 'f1', ...TEAMMATE }), 'conn-1')
    ).toBe(TEAM)
  })
})
