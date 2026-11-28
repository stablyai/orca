// A teammate's terminals, pages and files in a shared agent's Home are their own list's: each runs or
// reads on the host, and nothing of the owner's (lists, versions, picks, the window's page) moves.
// Through the real dispatcher, runtime, browser registry and record store; the host's PTY daemon and
// the computer hosting a page are the only stand-ins.
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { makePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { physicalReload } from '../../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { chatTabCommandsSettled } from '../../runtime/terminal/layout/session-layout-apply.test-fixture'
import { getRuntimeBrowserPageRegistry } from '../../runtime/browser/client-pages/runtime-browser-page-registry'
import { getBrowserHostLeaseRegistry } from '../../runtime/browser-host/leases/browser-host-lease-registry-instance'
import { O, rig, settleTeammateRig, TEAMMATE, type Tabs } from './teammate-tabs.test-support'
import { ownerWindowProbe } from './owner-window-probe.test-support'
import { personWorkspaceKey } from '../../../shared/workspace/identity/person-workspace-key'
import { openTerminal, startTerminalsOnTheHost } from './teammate-terminals.test-support'
import {
  browserUnavailableError,
  setRuntimeBrowserCommandsFactory
} from '../../runtime/browser/installation/runtime-browser-commands-factory'
import { orcadClientPageCommand } from '../../orcad/browser-providers/orcad-client-page-commands'
import { closeClientHostedBrowserPagesForWorktree } from '../../runtime/workspaces/removal/worktree-browser-client-page-close'
import {
  releaseRuntimeBrowserClientPageRecord,
  retainRuntimeBrowserClientPageRecord
} from '../../runtime/browser/client-pages/runtime-browser-client-page-release'
import { getBrowserHostRequestRegistry } from '../../runtime/browser-host/leases/browser-host-request-registry'
import { BROWSER_HOST_WEBVIEW_CAPABILITY } from '../../runtime/browser-host/leases/browser-host-capability-selection'
import { BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY } from '../../../shared/browser/client-hosting/browser-client-automation-protocol'
import { BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY } from '../../../shared/browser/client-hosting/browser-client-host-protocol'
import { installHookStatusSessionTabsRepublish } from '../../agent-hooks/runtime/hook-status-session-tabs-republish'
import type { AgentHookStatusRowMutation } from '../../agent-hooks/server/server-types'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../../shared/agent-session/view/structured-agent-session-projection'

afterEach(async () => {
  setRuntimeBrowserCommandsFactory(null)
  await settleTeammateRig()
})

type Rig = Awaited<ReturnType<typeof rig>>

/** Pages as a headless host serves them (orcad's client-page commands, no engine of its own). Set
 *  before the runtime starts, which reads it once. */
function servePagesHeadless() {
  const refuse = (): never => {
    throw browserUnavailableError()
  }
  setRuntimeBrowserCommandsFactory(
    (host) =>
      new Proxy(Object.create(null), {
        get: (_target, property) =>
          typeof property !== 'string' || property === 'then'
            ? undefined
            : (orcadClientPageCommand(host, property, refuse, () => false) ?? refuse)
      }),
    { headless: true, clientHostingWithoutEngine: true }
  )
}

/** The computer that hosts a page answers its create at once, as a paired desktop does. */
function hostPagesOnTheCallersComputer(r: Rig) {
  const leases = getBrowserHostLeaseRegistry(r.runtime)
  vi.spyOn(leases, 'createClientPage').mockImplementation(async (input) => {
    const placement = {
      kind: 'client' as const,
      browserHostClientId: input.browserHostClientId,
      browserHostGeneration: 1,
      pageHostGeneration: 1
    }
    input.committed?.(placement)
    return placement
  })
}

const openPage = async (r: Rig, deviceId: string) =>
  z.object({ browserPageId: z.string() }).parse(
    await r.call(deviceId, 'browser.tabCreate', {
      worktree: `id:${r.workspace}`,
      url: 'about:blank',
      placement: { kind: 'client', browserHostClientId: `${deviceId}-host` }
    })
  ).browserPageId
const openFile = async (r: Rig, deviceId: string, relativePath: string) =>
  z.object({ activeTabId: z.string().nullable() }).parse(
    await r.call(deviceId, 'session.tabs.openFile', {
      worktree: `id:${r.workspace}`,
      relativePath
    })
  ).activeTabId
const tabIds = (tabs: Tabs) => tabs.tabs.map((tab) => tab.id)
const pagesHeldBy = (r: Rig, deviceId: string) =>
  getRuntimeBrowserPageRegistry(r.runtime)
    .everyPage()
    .filter((page) => page.pairedDeviceId === deviceId)

/** All the owner has in the Home, byte for byte: their devices' lists, the host's list with its
 *  version and exit proofs, the owner's devices' picks, and the page pageless commands go to. */
async function ownersSide(r: Rig): Promise<string> {
  const picks = r.runtime['clientSessionTabSelections'].serialize()
  return JSON.stringify({
    view: await r.ownerView(),
    hostList: r.runtime['mobileSessionTabsByWorktree'].get(r.workspace) ?? null,
    picks: Object.entries(picks).filter(([device]) => device.startsWith('owner-')),
    page: getRuntimeBrowserPageRegistry(r.runtime)
      .everyPage(r.workspace)
      .find((page) => page.active)?.browserPageId
  })
}

it('opens a teammate’s terminal, page and file in their own list alone, each shown where they opened it', async () => {
  servePagesHeadless()
  const r = await rig()
  startTerminalsOnTheHost(r)
  hostPagesOnTheCallersComputer(r)
  await r.reveal('owner-desk', O)
  // The owner's own terminal there, as before.
  const ownersTerminal = await openTerminal(r, 'owner-desk')
  expect(tabIds(await r.list('owner-phone'))).toContain(ownersTerminal.id)
  await chatTabCommandsSettled()
  const before = await ownersSide(r)

  const terminal = await openTerminal(r, 'mate-desk')
  const shown = await r.list('mate-desk')
  expect(shown.activeTabId).toBe(terminal.id)
  // Its group lists and picks the terminal by its parent tab, as every list's groups do.
  const { parentTabId } = z
    .object({ parentTabId: z.string() })
    .parse(shown.tabs.find((tab) => tab.id === terminal.id))
  expect(shown.tabGroups).toMatchObject([{ activeTabId: parentTabId }])
  // Unprojected too: a device with no pick of its own reads the list's own group.
  expect((await r.list('mate-phone')).tabGroups).toMatchObject([{ activeTabId: parentTabId }])
  const page = await openPage(r, 'mate-desk')
  expect((await r.list('mate-desk')).activeTabId).toBe(page)
  const file = await openFile(r, 'mate-desk', 'notes/plan.md')
  await chatTabCommandsSettled()

  const mates = await r.list('mate-phone')
  expect(tabIds(mates)).toEqual([terminal.id, page, file])
  // Each device keeps its own pick: the one that opened them shows them, as on a paired server.
  expect(mates.tabGroups).toMatchObject([{ tabOrder: [parentTabId, page, file] }])
  expect(mates.tabs.at(-1)).toMatchObject({ type: 'markdown', relativePath: 'notes/plan.md' })
  expect((await r.list('mate-desk')).activeTabId).toBe(file)
  expect(await ownersSide(r)).toBe(before)
  expect(tabIds(await r.list('other-desk'))).toEqual([])
  // The host's census says whose the terminal is, so no window of the owner's adopts it.
  const census = z
    .object({ terminals: z.array(z.looseObject({ ptyId: z.string().nullable() })) })
    .parse(await r.call('owner-desk', 'terminal.list', { worktree: `id:${r.workspace}` }))
  expect(census.terminals.find((row) => row.ptyId === terminal.ptyId)).toMatchObject({
    heldByTeammate: true
  })

  // Closing ends each in their list alone; the host's list never hears of the exit.
  await r.call('mate-desk', 'session.tabs.close', {
    worktree: `id:${r.workspace}`,
    tabId: terminal.id,
    reason: 'user'
  })
  await chatTabCommandsSettled()
  expect(tabIds(await r.list('mate-phone'))).toEqual([page, file])
  expect(r.runtime['ptysById'].get(terminal.ptyId)?.connected).not.toBe(true)
  expect(await ownersSide(r)).toBe(before)
  for (const tabId of [file, page]) {
    await r.call('mate-desk', 'session.tabs.close', {
      worktree: `id:${r.workspace}`,
      tabId,
      reason: 'user'
    })
  }
  expect(tabIds(await r.list('mate-desk'))).toEqual([])
  expect(await ownersSide(r)).toBe(before)
})

it('keeps the host’s page and page list when a teammate opens or picks one', async () => {
  servePagesHeadless()
  const r = await rig()
  hostPagesOnTheCallersComputer(r)
  const worktree = `id:${r.workspace}`
  const pages = getRuntimeBrowserPageRegistry(r.runtime)
  const routed = () => pages.everyPage(r.workspace).find((page) => page.active)?.browserPageId
  const hostTabs = async () =>
    z
      .object({ tabs: z.array(z.object({ browserPageId: z.string() })) })
      .parse(await r.call('owner-desk', 'browser.tabList', { worktree }))
      .tabs.map((tab) => tab.browserPageId)
  const ownersPage = await openPage(r, 'owner-desk')
  expect(routed()).toBe(ownersPage)
  const ownersFrames = await r.subscribe('owner-phone')
  const framesBefore = ownersFrames.length

  // Opened at an address, so the page navigates after it is made, as a link does.
  const matesPage = z.object({ browserPageId: z.string() }).parse(
    await r.call('mate-desk', 'browser.tabCreate', {
      worktree,
      url: 'https://example.com/',
      placement: { kind: 'client', browserHostClientId: 'mate-desk-host' }
    })
  ).browserPageId
  expect(pages.getPage(matesPage)?.workspaceId).toMatch(/^person:/)
  expect(routed()).toBe(ownersPage)
  // The owner's and the agent's page list and indexes are the host's alone.
  expect(await hostTabs()).toEqual([ownersPage])
  // Picking theirs on their own strip, or by the page command, moves no host selection.
  await r.call('mate-desk', 'session.tabs.activate', {
    worktree,
    tabId: matesPage,
    navigation: 'caller'
  })
  await r.call('mate-desk', 'browser.tabSwitch', { worktree, page: matesPage })
  await chatTabCommandsSettled()
  expect(routed()).toBe(ownersPage)
  expect(tabIds(await r.list('owner-desk'))).toEqual([ownersPage])
  // Nothing of theirs reached the owner's stream.
  expect(ownersFrames.length).toBe(framesBefore)
})

it('keeps a teammate’s page in their own list across a host restart, and quiet to the owner', async () => {
  servePagesHeadless()
  const r = await rig()
  hostPagesOnTheCallersComputer(r)
  const ownersPage = await openPage(r, 'owner-desk')
  const ownersFrames = await r.subscribe('owner-phone')
  const framesBefore = ownersFrames.length
  const matesPage = await openPage(r, 'mate-desk')
  const page = getRuntimeBrowserPageRegistry(r.runtime).getPage(matesPage)!
  // Their computer goes away: the page is kept for its return, and only their list hears.
  retainRuntimeBrowserClientPageRecord(r.runtime, matesPage, page.placement)
  await chatTabCommandsSettled()
  expect(ownersFrames.length).toBe(framesBefore)

  const fresh = await rig({ opened: await physicalReload(r) })
  // As startup does.
  fresh.runtime.rehydrateClientHostedBrowserPages()
  expect(getRuntimeBrowserPageRegistry(fresh.runtime).getPage(matesPage)?.workspaceId).toMatch(
    /^person:/
  )
  expect(tabIds(await fresh.list('mate-phone'))).toEqual([matesPage])
  expect(tabIds(await fresh.list('owner-desk'))).toEqual([ownersPage])
})

it('never brings back a teammate’s page closed while their computer was away', async () => {
  servePagesHeadless()
  const r = await rig()
  hostPagesOnTheCallersComputer(r)
  const worktree = `id:${r.workspace}`
  await openPage(r, 'owner-desk')
  const matesPage = await openPage(r, 'mate-desk')
  const page = getRuntimeBrowserPageRegistry(r.runtime).getPage(matesPage)!
  // Their computer goes away, and they close the page from their phone.
  retainRuntimeBrowserClientPageRecord(r.runtime, matesPage, page.placement)
  await r.call('mate-phone', 'session.tabs.close', { worktree, tabId: matesPage, reason: 'user' })
  await chatTabCommandsSettled()
  const ownersFrames = await r.subscribe('owner-phone')
  const before = await ownersSide(r)
  const framesBefore = ownersFrames.length

  // It returns after a host restart still showing the page, as the host before the restart made it.
  const replies = r.stream('mate-desk', 'browser.clientHost.attach', {
    authorityRuntimeId: r.runtime.getRuntimeId(),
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

/** The hook server's status rows, as the runtime's republisher hears them. */
function hookStatusRows(r: Rig): {
  report: (identity: AgentHookStatusRowMutation['after']) => void
  uninstall: () => void
} {
  let mutate: ((mutation: AgentHookStatusRowMutation) => void) | undefined
  const uninstall = installHookStatusSessionTabsRepublish(
    {
      subscribeStatusRowMutations: (listener) => {
        mutate = listener
        return () => {}
      },
      subscribeStatusFreshness: () => () => {}
    },
    () => r.runtime
  )
  return { report: (after) => mutate?.({ before: null, after }), uninstall }
}

it('keeps a hook status from a teammate’s terminal or chat out of the owner’s list', async () => {
  const r = await rig()
  startTerminalsOnTheHost(r)
  await openTerminal(r, 'owner-desk')
  const matesTerminal = await openTerminal(r, 'mate-desk')
  const matesChat = await r.create('mate-desk')
  await chatTabCommandsSettled()
  const hooks = hookStatusRows(r)
  const ownersFrames = await r.subscribe('owner-phone')
  // The owner's first read settles their own pick into their list's group.
  await ownersSide(r)
  const before = await ownersSide(r)
  const framesBefore = ownersFrames.length
  const matesFrames = await r.subscribe('mate-phone')

  // An agent in Mate's terminal reports as a hook script does: its pane and workspace, no handle.
  const [tabId, leafId] = matesTerminal.id.split('::')
  let matesBefore = matesFrames.length
  hooks.report({ paneKey: makePaneKey(tabId!, leafId!), worktreeId: r.workspace })
  await vi.waitFor(() => expect(matesFrames.length).toBeGreaterThan(matesBefore))
  // Mate's chat runs a turn.
  matesBefore = matesFrames.length
  hooks.report({
    paneKey: structuredAgentSessionPaneKey(structuredAgentSessionTabId(matesChat), matesChat),
    worktreeId: r.workspace
  })
  await vi.waitFor(() => expect(matesFrames.length).toBeGreaterThan(matesBefore))
  // A row no chat, terminal or pane here names (its terminal long gone) reaches no list.
  hooks.report({ paneKey: makePaneKey(randomUUID(), randomUUID()), worktreeId: r.workspace })
  await chatTabCommandsSettled()
  hooks.uninstall()
  expect(ownersFrames.length).toBe(framesBefore)
  expect(await ownersSide(r)).toBe(before)
})

it('still republishes a hook status from the owner’s restored terminal and legacy pane', async () => {
  const first = await rig()
  startTerminalsOnTheHost(first)
  const ownersTerminal = await openTerminal(first, 'owner-desk')
  await chatTabCommandsSettled()
  // Restored after a restart: the host's list keeps its tab, with no process or window pane yet.
  const r = await rig({ opened: await physicalReload(first) })
  await r.list('owner-desk')
  const snapshot = r.runtime['mobileSessionTabsByWorktree'].get(r.workspace)!
  const restored = snapshot.tabs.find((tab) => tab.id === ownersTerminal.id)
  expect(r.runtime['ptysById'].get(ownersTerminal.ptyId)).toBeUndefined()
  if (restored?.type !== 'terminal') {
    throw new Error('the owner’s restored terminal is not in the host’s list')
  }
  // A tab an older window saved with a numeric pane id.
  r.runtime['storeMobileSessionSnapshot'](r.workspace, {
    ...snapshot,
    tabs: [
      ...snapshot.tabs,
      { ...restored, id: 'legacy-tab::pane:1', parentTabId: 'legacy-tab', leafId: 'pane:1' }
    ]
  })
  const hooks = hookStatusRows(r)
  const ownersFrames = await r.subscribe('owner-phone')
  const [tabId, leafId] = ownersTerminal.id.split('::')
  for (const paneKey of [makePaneKey(tabId!, leafId!), 'legacy-tab:1']) {
    const before = ownersFrames.length
    hooks.report({ paneKey, worktreeId: r.workspace })
    await vi.waitFor(() => expect(ownersFrames.length, paneKey).toBeGreaterThan(before))
  }
  hooks.uninstall()
})

it('shows the name a teammate gives their terminal in their own list', async () => {
  const r = await rig()
  startTerminalsOnTheHost(r)
  const matesTerminal = await openTerminal(r, 'mate-desk')
  await chatTabCommandsSettled()
  await r.call('mate-desk', 'terminal.rename', { terminal: matesTerminal.terminal, title: 'Build' })
  await chatTabCommandsSettled()
  expect(
    (await r.list('mate-phone')).tabs.find((tab) => tab.id === matesTerminal.id)
  ).toMatchObject({ customTitle: 'Build' })
})

it('redraws a teammate’s list alone when their terminal’s title changes', async () => {
  const r = await rig()
  startTerminalsOnTheHost(r)
  await openTerminal(r, 'owner-desk')
  const matesTerminal = await openTerminal(r, 'mate-desk')
  await chatTabCommandsSettled()
  const ownersFrames = await r.subscribe('owner-phone')
  const before = await ownersSide(r)
  const framesBefore = ownersFrames.length
  const matesFrames = await r.subscribe('mate-phone')

  r.runtime.onPtyData(matesTerminal.ptyId, '\x1b]0;Mate build\x07', 1)
  await vi.waitFor(() =>
    expect(matesFrames.at(-1)?.tabs.find((tab) => tab.id === matesTerminal.id)).toMatchObject({
      title: 'Mate build'
    })
  )
  await chatTabCommandsSettled()
  expect(ownersFrames.length).toBe(framesBefore)
  expect(await ownersSide(r)).toBe(before)
})

it('never adopts a teammate’s terminal into the host’s saved layout', async () => {
  const r = await rig()
  startTerminalsOnTheHost(r)
  // The host's live terminals, as its controller lists them.
  r.runtime['ptyController'] = { ...r.runtime['ptyController']!, listProcesses: async () => [] }
  const matesTerminal = await openTerminal(r, 'mate-desk')
  await chatTabCommandsSettled()
  const before = await ownersSide(r)
  const savedBefore = JSON.stringify(r.runtime['getWorkspaceSessionForWorktree'](r.workspace))
  const pty = r.runtime['ptysById'].get(matesTerminal.ptyId)!
  const [tabId, leafId] = matesTerminal.id.split('::')
  const adopt = {
    worktree: `id:${r.workspace}`,
    expectedTopologyRevision: r.runtime['getTerminalTopologyRevision'](r.workspace),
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
  expect(JSON.stringify(r.runtime['getWorkspaceSessionForWorktree'](r.workspace))).toBe(savedBefore)
  expect(await ownersSide(r)).toBe(before)
})

it('never picks a teammate’s computer for a page no one placed, nor asks it to host one', async () => {
  servePagesHeadless()
  const r = await rig()
  hostPagesOnTheCallersComputer(r)
  const worktree = `id:${r.workspace}`
  r.stream('mate-desk', 'browser.clientHost.attach', {
    authorityRuntimeId: r.runtime.getRuntimeId(),
    browserHostClientId: 'mate-desk-host',
    hostCapabilities: [BROWSER_HOST_WEBVIEW_CAPABILITY, BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY]
  })
  r.stream('mate-desk', 'runtime.clientEvents.subscribe', { browserHostRequests: true })
  await vi.waitFor(() =>
    expect(getBrowserHostLeaseRegistry(r.runtime).select('mate-desk-host').pairedDeviceId).toBe(
      'mate-desk'
    )
  )
  expect(getBrowserHostRequestRegistry(r.runtime).hasVolunteer()).toBe(false)
  // The owner's open has no computer to go to; Mate's own create still lands on theirs.
  expect(
    await r.send('owner-desk', 'browser.openUrl', { worktree, url: 'https://example.com/' })
  ).toMatchObject({ ok: false })
  expect(pagesHeldBy(r, 'mate-desk')).toEqual([])
  await openPage(r, 'mate-desk')
  expect(pagesHeldBy(r, 'mate-desk')).toHaveLength(1)
  // An owner's computer volunteers as before.
  r.stream('owner-desk', 'runtime.clientEvents.subscribe', { browserHostRequests: true })
  await vi.waitFor(() => expect(getBrowserHostRequestRegistry(r.runtime).hasVolunteer()).toBe(true))
})

it('ends a teammate’s terminal that exits on its own in their list alone', async () => {
  const r = await rig()
  startTerminalsOnTheHost(r)
  await r.reveal('owner-desk', O)
  const terminal = await openTerminal(r, 'mate-desk')
  await chatTabCommandsSettled()
  const before = await ownersSide(r)

  await r.runtime.onPtyExit(terminal.ptyId, 0)
  await chatTabCommandsSettled()
  expect(tabIds(await r.list('mate-desk'))).toEqual([])
  // Gone from their saved list too, so a restart brings back no dead tab.
  expect(JSON.stringify(r.runtime['personSessionTabs'].serialize())).not.toContain(terminal.ptyId)
  expect(await ownersSide(r)).toBe(before)
})

it('files a teammate’s pages under their own workspace: opened, closed, released and restarted there alone', async () => {
  servePagesHeadless()
  const r = await rig()
  hostPagesOnTheCallersComputer(r)
  const worktree = `id:${r.workspace}`
  const K = personWorkspaceKey({
    folderWorkspaceId: r.workspace.slice('folder:'.length),
    ...TEAMMATE
  })
  const pages = getRuntimeBrowserPageRegistry(r.runtime)
  const ownersPage = await openPage(r, 'owner-desk')
  await chatTabCommandsSettled()
  const ownersPages = () => JSON.stringify(pages.pagesOf(r.workspace))
  const pagesBefore = ownersPages()
  const probe = ownerWindowProbe(r.runtime, r.profile, r.workspace)
  const ownerBefore = await probe.ownerState()
  const before = await ownersSide(r)
  const inK = () =>
    (r.runtime['mobileSessionTabsByWorktree'].get(K)?.tabs ?? []).map((tab) => tab.id)
  try {
    const closed = await openPage(r, 'mate-desk')
    const released = await openPage(r, 'mate-desk')
    const kept = await openPage(r, 'mate-desk')
    await chatTabCommandsSettled()
    expect(pages.pagesOf(K).map((page) => page.browserPageId)).toEqual([closed, released, kept])
    expect(inK()).toEqual([closed, released, kept])
    // The host's selection, which pageless commands follow, stays on the owner's page.
    expect(
      pages
        .everyPage()
        .filter((page) => page.active)
        .map((page) => page.browserPageId)
    ).toEqual([ownersPage])

    // Closed, and released by a host that gave it up: gone from their workspace, no ghost left.
    await r.call('mate-desk', 'session.tabs.close', { worktree, tabId: closed, reason: 'user' })
    const releasing = pages.getPage(released)!
    releaseRuntimeBrowserClientPageRecord(r.runtime, released, releasing.placement)
    await chatTabCommandsSettled()
    expect(pages.getPage(closed)).toBeUndefined()
    expect(pages.getPage(released)).toBeUndefined()
    expect(inK()).toEqual([kept])
    expect(tabIds(await r.list('mate-phone'))).toEqual([kept])

    expect(ownersPages()).toBe(pagesBefore)
    expect(await ownersSide(r)).toBe(before)
    expect(probe.relays.filter((relay) => relay.name !== 'sleepingMailChanged')).toEqual([])
    expect(await probe.ownerState()).toBe(ownerBefore)
  } finally {
    probe.close()
  }
  // Their computer goes away, then the host restarts: the page comes back in their workspace.
  retainRuntimeBrowserClientPageRecord(r.runtime, inK()[0]!, pages.getPage(inK()[0]!)!.placement)
  await chatTabCommandsSettled()
  const fresh = await rig({ opened: await physicalReload(r) })
  fresh.runtime.rehydrateClientHostedBrowserPages()
  const freshPages = getRuntimeBrowserPageRegistry(fresh.runtime)
  expect(freshPages.pagesOf(K)).toHaveLength(1)
  expect(tabIds(await fresh.list('mate-phone'))).toHaveLength(1)
  expect(tabIds(await fresh.list('owner-desk'))).toEqual([ownersPage])
  expect(freshPages.pagesOf(fresh.workspace).map((page) => page.browserPageId)).toEqual([
    ownersPage
  ])
})

it('names a teammate’s page to the computer hosting it by the Home, never their own workspace’s key', async () => {
  servePagesHeadless()
  const r = await rig()
  const placed = vi.spyOn(getBrowserHostLeaseRegistry(r.runtime), 'createClientPage')
  hostPagesOnTheCallersComputer(r)
  const matesPage = await openPage(r, 'mate-desk')
  const pages = getRuntimeBrowserPageRegistry(r.runtime)
  const K = personWorkspaceKey({
    folderWorkspaceId: r.workspace.slice('folder:'.length),
    ...TEAMMATE
  })
  expect(pages.getPage(matesPage)?.workspaceId).toBe(K)
  // Their computer goes away with the page, then comes back: the host asks it to recreate the page.
  retainRuntimeBrowserClientPageRecord(r.runtime, matesPage, pages.getPage(matesPage)!.placement)
  placed.mockRestore()
  const events = r.stream('mate-desk', 'browser.clientHost.attach', {
    authorityRuntimeId: r.runtime.getRuntimeId(),
    browserHostClientId: 'mate-desk-host',
    pageCommandProtocolVersion: 1,
    pageInventoryProtocolVersion: 1,
    pageInventory: [],
    pageReconciliationProtocolVersion: 1,
    hostCapabilities: [
      BROWSER_HOST_WEBVIEW_CAPABILITY,
      BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY,
      BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY
    ]
  })
  const Command = z.object({
    result: z.object({
      type: z.literal('command'),
      browserPageId: z.string(),
      command: z.looseObject({ type: z.string(), workspaceId: z.string().optional() })
    })
  })
  const recreated = () =>
    events.flatMap((event) => {
      const parsed = Command.safeParse(event)
      return parsed.success && parsed.data.result.browserPageId === matesPage
        ? [parsed.data.result.command]
        : []
    })
  await vi.waitFor(() => expect(recreated()).not.toEqual([]))
  expect(recreated().map((command) => command.workspaceId)).toEqual(
    recreated().map(() => r.workspace)
  )
  expect(pages.getPage(matesPage)?.workspaceId).toBe(K)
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
    authorityRuntimeId: r.runtime.getRuntimeId(),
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
    retainRuntimeBrowserClientPageRecord(r.runtime, matesPage, page.placement)
    await chatTabCommandsSettled()
    const fresh = await rig({ opened: await physicalReload(r) })
    if (rehydrated) {
      fresh.runtime.rehydrateClientHostedBrowserPages()
    }
    const K = personWorkspaceKey({
      folderWorkspaceId: fresh.workspace.slice('folder:'.length),
      ...TEAMMATE
    })
    const pages = getRuntimeBrowserPageRegistry(fresh.runtime)
    // Every read of a Home whose restored pages are unreconciled re-stores the host's list at a new
    // version, so versions are left out; the rest is byte for byte.
    const owners = async () => (await ownersSide(fresh)).replace(/\\*"snapshotVersion\\*":\d+/g, '')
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

it('recreates a teammate’s page their computer never confirmed, above the generation it reported, in their own workspace', async () => {
  servePagesHeadless()
  const r = await rig()
  hostPagesOnTheCallersComputer(r)
  const ownersPage = await openPage(r, 'owner-desk')
  const matesPage = await openPage(r, 'mate-desk')
  const pages = getRuntimeBrowserPageRegistry(r.runtime)
  const page = pages.getPage(matesPage)!
  const K = personWorkspaceKey({
    folderWorkspaceId: r.workspace.slice('folder:'.length),
    ...TEAMMATE
  })
  await chatTabCommandsSettled()
  const before = await ownersSide(r)
  vi.restoreAllMocks()

  const replies = returnWithPage(r, page, 'outcomeUnknown', r.runtime.getRuntimeId())
  await vi.waitFor(async () => {
    await answerEveryCommand(r, replies)
    expect(pages.getPage(matesPage)?.url).toBe('https://example.com/')
  })
  await chatTabCommandsSettled()
  expect(pages.getPage(matesPage)).toMatchObject({
    workspaceId: K,
    placement: { browserHostClientId: 'mate-desk-host', pageHostGeneration: 2 }
  })
  expect(await ownersSide(r)).toBe(before)
  expect(pages.pagesOf(r.workspace).map((p) => p.browserPageId)).toEqual([ownersPage])
  expect(tabIds(await r.list('mate-phone'))).toEqual([matesPage])
})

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

  closeClientHostedBrowserPagesForWorktree(r.runtime, r.workspace)
  await chatTabCommandsSettled()
  // Nothing is left for a reused path to bring back, in either list.
  expect(pages.everyPage()).toEqual([])
  expect(r.runtime['mobileSessionTabsByWorktree'].get(K)?.tabs ?? []).toEqual([])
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
    const answer = (deviceId: string, method: string, params: object = {}) =>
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
