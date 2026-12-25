// A teammate's terminals, pages and files in a shared agent's Home are their own list's: each runs or
// reads on the host, and nothing of the owner's (lists, versions, picks, the window's page) moves.
// Through the real dispatcher, runtime, browser registry and record store; the host's PTY daemon and

import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { physicalReload } from '../../runtime/agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { chatTabCommandsSettled } from '../../runtime/terminal/layout/session-layout-apply.test-fixture'
import { getRuntimeBrowserPageRegistry } from '../../runtime/browser/client-pages/runtime-browser-page-registry'
import { rig, settleTeammateRig, TEAMMATE, type Tabs } from './teammate-tabs.test-support'
import { personWorkspaceKey } from '../../../shared/workspace/identity/person-workspace-key'
import { openTerminal, startTerminalsOnTheHost } from './teammate-terminals.test-support'
import { setRuntimeBrowserCommandsFactory } from '../../runtime/browser/installation/runtime-browser-commands-factory'
import {
  hostPagesOnTheCallersComputer,
  openPage,
  ownersSide,
  servePagesHeadless,
  type Rig
} from './teammate-browser-pages.test-support'
import { closeClientHostedBrowserPagesForWorktree } from '../../runtime/workspaces/removal/worktree-browser-client-page-close'
import { retainRuntimeBrowserClientPageRecord } from '../../runtime/browser/client-pages/runtime-browser-client-page-release'
import { BROWSER_HOST_WEBVIEW_CAPABILITY } from '../../runtime/browser-host/leases/browser-host-capability-selection'
import { BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY } from '../../../shared/browser/client-hosting/browser-client-host-protocol'
// Loaded up front: the code under test imports it lazily, and a cold load outlasts the wait.
import '../../agent-hooks/runtime/hook-status-session-tabs-republish'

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
