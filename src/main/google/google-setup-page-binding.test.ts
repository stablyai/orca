import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { BotHomeOf } from '../../shared/bots/bot-home-of'
import {
  DESKTOP_BROWSER_BRIDGE_SCOPE_CODE,
  DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE
} from '../../shared/browser/client-hosting/desktop-browser-bridge-protocol'
import type { GoogleSetupRun } from '../../shared/google/google-setup-run'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { personWorkspaceKey } from '../../shared/workspace/identity/person-workspace-key'
import { teammateTabListKey } from '../bots/team-share/teammate-rules'
import {
  isPageTextWithheld,
  setPageTextWithheld,
  stripWithheldActionEffectsPage
} from '../browser/agent-browser/agent-browser-withheld-page-text'
import { BrowserError } from '../browser/browser-error'
import { ElectronSidecarTabRegistry } from '../orcad/browser-providers/electron/electron-sidecar-tab-registry'
import { getRuntimeBrowserPageRegistry } from '../runtime/browser/client-pages/runtime-browser-page-registry'
import {
  runtimeBrowserEngineWorktreeIdForTab,
  setRuntimeBrowserCommandsFactory
} from '../runtime/browser/installation/runtime-browser-commands-factory'
import {
  getDesktopBrowserBridgeRegistry,
  setDesktopBrowserBridgeHostEnabled
} from '../runtime/desktop-browser-bridge/desktop-browser-bridge-registry'
import { InvalidArgumentError } from '../runtime/rpc/core'
import { googleSetupWithholdsPageText } from './google-setup-key-download'
import { GoogleSetupRuns } from './google-setup-runs'
import {
  requireSetupPageInAgentWorkspace,
  setOwnBrowserPageWorkspace
} from './google-setup-page-binding'

const BOT_A = { id: 'bot-a', folderWorkspaceId: 'folder-a' }
const BOT_B = { id: 'bot-b', folderWorkspaceId: 'folder-b' }
const FOLDER_A = folderWorkspaceKey(BOT_A.folderWorkspaceId)
const FOLDER_B = folderWorkspaceKey(BOT_B.folderWorkspaceId)
const makeRuntime = () => ({ getRuntimeId: () => 'rt-vps', bots: { list: () => [BOT_A, BOT_B] } })
const checkPage = (
  rt: ReturnType<typeof makeRuntime>,
  botId: string,
  page: string,
  setupHome?: BotHomeOf
) =>
  requireSetupPageInAgentWorkspace(
    rt,
    botId,
    { action: 'set', browserPageId: page },
    setupHome ? { setupHome } : undefined
  )
const makeRun = (overrides: Partial<GoogleSetupRun>): GoogleSetupRun => ({
  id: 'run-1',
  botId: BOT_A.id,
  state: 'running',
  mode: 'do-it-for-me',
  browserPageId: 'page-a-1',
  steps: { client: { status: 'active', at: 1 } },
  answers: {},
  startedAt: 1,
  updatedAt: 1,
  revision: 1,
  ...overrides
})

const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.()
  }
  setOwnBrowserPageWorkspace(null)
  setPageTextWithheld(null)
  setDesktopBrowserBridgeHostEnabled(false)
  setRuntimeBrowserCommandsFactory(null)
})

function attachBridge(
  rt: ReturnType<typeof makeRuntime>,
  reply: (
    ws?: string
  ) => { ok: true; result: unknown } | { ok: false; error: { code: string; message: string } }
) {
  setDesktopBrowserBridgeHostEnabled(true)
  const bridge = getDesktopBrowserBridgeRegistry(rt)
  const caller = { connectionId: 'c1', pairedDeviceId: 'd1' }
  const h = bridge.attach({
    ...caller,
    emit: (e) => {
      if (e.type === 'request') {
        bridge.settle(caller, {
          attachmentId: h.attachmentId,
          requestId: e.requestId,
          ...reply(e.workspaceId)
        })
      }
    }
  })
  cleanups.push(() => h.detach())
}

describe('requireSetupPageInAgentWorkspace', () => {
  it('enforces bot-folder ownership on desktop-bridged tabs, blocks teammates, and wraps bridge errors', async () => {
    const rt = makeRuntime()
    attachBridge(rt, (ws) =>
      ws === FOLDER_A
        ? {
            ok: true,
            result: {
              tabs: [
                { browserPageId: 'page-a-1', worktreeId: FOLDER_A },
                { browserPageId: 'page-mismatch', worktreeId: FOLDER_B }
              ]
            }
          }
        : { ok: false, error: { code: DESKTOP_BROWSER_BRIDGE_SCOPE_CODE, message: 'out of scope' } }
    )
    await expect(checkPage(rt, BOT_A.id, 'page-a-1')).resolves.toBeUndefined()
    await Promise.all(
      (
        [
          [BOT_A.id, 'page-other', 'owner'],
          [BOT_A.id, 'page-mismatch', 'owner'],
          [BOT_B.id, 'page-a-1', 'owner'],
          [BOT_A.id, 'page-a-1', { accountId: 'acct-1' }]
        ] as const
      ).map(([botId, page, home]) =>
        expect(checkPage(rt, botId, page, home)).rejects.toThrow("isn't one of this agent's tabs")
      )
    )
    const offline = makeRuntime()
    attachBridge(offline, () => ({
      ok: false,
      error: { code: DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE, message: 'No open window.' }
    }))
    await expect(checkPage(offline, BOT_A.id, 'page-a-1')).rejects.toThrow(
      'on the paired desktop: No open window.'
    )
    const malformed = makeRuntime()
    attachBridge(malformed, () => ({ ok: true, result: { invalid: true } }))
    await expect(checkPage(malformed, BOT_A.id, 'page-a-1')).rejects.toThrow('unreadable tab list')
  })

  it('enforces bot-folder ownership and teammate isolation for orcad engine tabs', async () => {
    const rt = makeRuntime()
    const tabs = new ElectronSidecarTabRegistry()
    tabs.register('sc-a', 'page-sc-a', FOLDER_A)
    tabs.register('sc-b', 'page-sc-b', FOLDER_B)
    tabs.register('sc-u', 'page-sc-u', undefined)
    let available = true
    setRuntimeBrowserCommandsFactory(
      () => {
        throw new BrowserError('browser_unavailable', 'unused')
      },
      { isAvailable: () => available, getWorktreeIdForTab: (id) => tabs.find(id)?.worktreeId }
    )
    setOwnBrowserPageWorkspace((id) => runtimeBrowserEngineWorktreeIdForTab(id) ?? null)

    await expect(checkPage(rt, BOT_A.id, 'page-sc-a', 'owner')).resolves.toBeUndefined()
    await Promise.all([
      expect(checkPage(rt, BOT_A.id, 'page-sc-b', 'owner')).rejects.toThrow(InvalidArgumentError),
      expect(checkPage(rt, BOT_A.id, 'page-sc-u', 'owner')).rejects.toThrow(InvalidArgumentError),
      expect(checkPage(rt, BOT_A.id, 'page-sc-a', { accountId: 'acct-1' })).rejects.toThrow(
        InvalidArgumentError
      )
    ])
    available = false
    await expect(checkPage(rt, BOT_A.id, 'page-sc-a', 'owner')).rejects.toThrow(
      InvalidArgumentError
    )
  })

  it('enforces symmetric owner vs teammate isolation on client-hosted pages', async () => {
    const rt = makeRuntime()
    const pages = getRuntimeBrowserPageRegistry(rt)
    pages.setHolderLookup((id) =>
      id === 'page-mate-a' ? teammateTabListKey({ botId: BOT_A.id, accountId: 'acct-1' }) : null
    )
    const pub = (browserPageId: string) =>
      pages.publishClientPage({
        browserPageId,
        workspaceId: FOLDER_A,
        browserProfileId: 'default',
        executionHostKey: 'local',
        placement: {
          kind: 'client',
          browserHostClientId: 'd1',
          browserHostGeneration: 1,
          pageHostGeneration: 1
        },
        pairedDeviceId: 'd1',
        url: 'https://console.cloud.google.com/',
        loading: false,
        active: true
      })
    pub('page-owner-a')
    pub('page-mate-a')

    await expect(checkPage(rt, BOT_A.id, 'page-owner-a', 'owner')).resolves.toBeUndefined()
    await expect(
      checkPage(rt, BOT_A.id, 'page-mate-a', { accountId: 'acct-1' })
    ).resolves.toBeUndefined()
    await expect(checkPage(rt, BOT_A.id, 'page-mate-a', 'owner')).rejects.toThrow(
      InvalidArgumentError
    )
    await expect(checkPage(rt, BOT_A.id, 'page-owner-a', { accountId: 'acct-1' })).rejects.toThrow(
      InvalidArgumentError
    )
  })
})

describe('Google setup page-text withholding', () => {
  it('withholds during active runs regardless of step status or bridge alias, and stops once done', () => {
    let run = makeRun({ steps: {} })
    setPageTextWithheld((page) =>
      googleSetupWithholdsPageText(() => [run], page, {
        botWorkspace: (id) => (id === BOT_A.id ? FOLDER_A : null)
      })
    )
    const fx = { ok: true, effects: { settled: true, page: 'GOCSPX-secret' } }
    const stripped = { ok: true, effects: { settled: true } }
    expect(stripWithheldActionEffectsPage(fx, { browserPageId: 'page-a-1' })).toEqual(stripped)
    expect(
      stripWithheldActionEffectsPage(fx, {
        browserPageId: 'unified-alias',
        workspaceId: FOLDER_A,
        unverifiedPageId: true
      })
    ).toEqual(stripped)
    expect(
      stripWithheldActionEffectsPage(fx, {
        browserPageId: 'page-b',
        workspaceId: FOLDER_B,
        unverifiedPageId: true
      })
    ).toEqual(fx)
    run = makeRun({ state: 'done', steps: { client: { status: 'done', at: 2 } } })
    expect(stripWithheldActionEffectsPage(fx, { browserPageId: 'page-a-1' })).toEqual(fx)
  })

  it('keeps Google Cloud Clients page changes when no setup run owns the page and skips unrelated URLs', () => {
    const clientsUrl = 'https://console.cloud.google.com/auth/clients?project=demo'
    const otherUrl = 'https://console.cloud.google.com/apis/dashboard'
    const fx = { ok: true, url: clientsUrl, effects: { settled: true, page: 'button clicked' } }
    const stripped = { ok: true, url: clientsUrl, effects: { settled: true } }
    const botWorkspace = (id: string) => (id === BOT_A.id ? FOLDER_A : null)
    const pageWorkspaces: Record<string, string> = {
      'page-a-1': FOLDER_A,
      'page-a-prev': FOLDER_A,
      'page-b-1': FOLDER_B,
      'page-wt-1': 'wt-1'
    }
    const workspaceOfPage = (id: string) => pageWorkspaces[id] ?? null

    // Unrelated URLs never consult setup runs or remote-host checks.
    let runReads = 0
    expect(
      googleSetupWithholdsPageText(
        () => {
          runReads += 1
          return []
        },
        { browserPageId: 'page-a-1', url: otherUrl },
        { botWorkspace, workspaceOfPage, isLoaded: () => false, isRemoteHostedPage: () => true }
      )
    ).toBe(false)
    expect(runReads).toBe(0)

    // Profile with no Google setup runs: Google Cloud Clients page changes are preserved on local
    // and bridged targets alike.
    setPageTextWithheld((page) =>
      googleSetupWithholdsPageText(() => [], page, {
        botWorkspace,
        workspaceOfPage,
        isLoaded: () => true
      })
    )
    expect(
      stripWithheldActionEffectsPage(fx, { browserPageId: 'page-wt-1', workspaceId: 'wt-1' })
    ).toEqual(fx)
    expect(stripWithheldActionEffectsPage(fx, { browserPageId: 'bridged-only' })).toEqual(fx)
    expect(isPageTextWithheld({ browserPageId: 'page-wt-1', url: clientsUrl })).toBe(false)

    // Paired desktop acting for a remote host keeps URL-only withholding on Clients pages.
    expect(
      googleSetupWithholdsPageText(
        () => [],
        { browserPageId: 'page-remote', url: clientsUrl },
        { botWorkspace, workspaceOfPage, isLoaded: () => true, isRemoteHostedPage: () => true }
      )
    ).toBe(true)

    // Profile with a setup run for BOT_A: withhold BOT_A's tab, moved tab, person workspace,
    // done/cancelled runs, and workspace-less bridged targets, while unrelated workspaces stay open.
    let runs = [makeRun({ state: 'running', browserPageId: 'page-a-1' })]
    setPageTextWithheld((page) =>
      googleSetupWithholdsPageText(() => runs, page, {
        botWorkspace,
        workspaceOfPage,
        isLoaded: () => true
      })
    )
    expect(
      stripWithheldActionEffectsPage(fx, { browserPageId: 'page-b-1', workspaceId: FOLDER_B })
    ).toEqual(fx)
    expect(isPageTextWithheld({ browserPageId: 'page-wt-1', url: clientsUrl })).toBe(false)
    expect(isPageTextWithheld({ browserPageId: 'page-a-1', url: clientsUrl })).toBe(true)
    expect(isPageTextWithheld({ browserPageId: 'page-a-prev', url: clientsUrl })).toBe(true)
    expect(
      stripWithheldActionEffectsPage(fx, { browserPageId: 'page-a-prev', workspaceId: FOLDER_A })
    ).toEqual(stripped)
    // Bridged targets without workspaceId fail closed once a setup run exists (verified or alias).
    expect(stripWithheldActionEffectsPage(fx, { browserPageId: 'bridged-other' })).toEqual(stripped)
    expect(
      stripWithheldActionEffectsPage(fx, {
        browserPageId: 'unified-alias',
        unverifiedPageId: true
      })
    ).toEqual(stripped)

    // Unbound, cancelled, and done setup runs still withhold BOT_A's workspace on Clients pages.
    for (const next of [
      makeRun({ state: 'running', browserPageId: undefined }),
      makeRun({ state: 'cancelled', browserPageId: 'page-a-1' }),
      makeRun({ state: 'done', browserPageId: 'page-a-1' })
    ]) {
      runs = [next]
      expect(isPageTextWithheld({ browserPageId: 'page-a-prev', url: clientsUrl })).toBe(true)
      expect(isPageTextWithheld({ browserPageId: 'page-wt-1', url: clientsUrl })).toBe(false)
      expect(stripWithheldActionEffectsPage(fx, { browserPageId: 'bridged-other' })).toEqual(
        stripped
      )
    }

    // Person workspaces match the bot's physical Home folder regardless of run.home.
    const teammateWs = personWorkspaceKey({
      folderWorkspaceId: BOT_A.folderWorkspaceId,
      botId: BOT_A.id,
      accountId: 'acct-1'
    })
    runs = [
      makeRun({ state: 'running', browserPageId: 'page-mate-a', home: { accountId: 'acct-1' } })
    ]
    expect(
      isPageTextWithheld({
        browserPageId: 'page-mate-prev',
        workspaceId: teammateWs,
        url: clientsUrl
      })
    ).toBe(true)
    expect(
      isPageTextWithheld({ browserPageId: 'page-a-1', workspaceId: FOLDER_A, url: clientsUrl })
    ).toBe(true)
    expect(
      isPageTextWithheld({ browserPageId: 'page-b-1', workspaceId: FOLDER_B, url: clientsUrl })
    ).toBe(false)
  })

  it('fails closed on unreadable run files (EISDIR) and covers pending writes', async () => {
    const clientsUrl = 'https://console.cloud.google.com/auth/clients?project=demo'
    const otherUrl = 'https://console.cloud.google.com/apis/dashboard'
    const botWorkspace = (id: string) => (id === BOT_A.id ? FOLDER_A : null)
    const root = mkdtempSync(join(tmpdir(), 'orca-google-withhold-'))
    cleanups.push(() => rmSync(root, { recursive: true, force: true }))

    // Absent runs file (ENOENT) resolves as loaded-and-empty: Clients and no-URL pages stay open.
    const missingRuns = new GoogleSetupRuns(() => join(root, 'missing-runs.json'))
    const missingOptions = {
      botWorkspace,
      isLoaded: () => missingRuns.isLoaded(),
      activeRuns: () => missingRuns.activeRuns()
    }
    expect(
      googleSetupWithholdsPageText(
        () => missingRuns.list('with-pending'),
        { browserPageId: 'page-wt-1', workspaceId: 'wt-1', url: clientsUrl },
        missingOptions
      )
    ).toBe(false)
    expect(
      googleSetupWithholdsPageText(
        () => missingRuns.list('with-pending'),
        { browserPageId: 'page-a-1', workspaceId: FOLDER_A },
        missingOptions
      )
    ).toBe(false)
    expect(missingRuns.isLoaded()).toBe(true)

    // Unreadable runs file (EISDIR): fail closed on Clients URL and no-URL replies; skip other URLs.
    const blockedPath = join(root, 'blocked-runs.json')
    mkdirSync(blockedPath)
    const blockedRuns = new GoogleSetupRuns(() => blockedPath)
    const blockedCheck = (page: { browserPageId: string; workspaceId?: string; url?: string }) =>
      googleSetupWithholdsPageText(() => blockedRuns.list('with-pending'), page, {
        botWorkspace,
        isLoaded: () => blockedRuns.isLoaded(),
        activeRuns: () => blockedRuns.activeRuns()
      })
    expect(blockedCheck({ browserPageId: 'page-wt-1', workspaceId: 'wt-1', url: otherUrl })).toBe(
      false
    )
    expect(blockedCheck({ browserPageId: 'page-wt-1', workspaceId: 'wt-1', url: clientsUrl })).toBe(
      true
    )
    expect(blockedCheck({ browserPageId: 'page-wt-1', workspaceId: 'wt-1' })).toBe(true)
    expect(blockedRuns.isLoaded()).toBe(false)

    // Pending writes ('with-pending') withhold immediately before the async disk write lands.
    const pendingRuns = new GoogleSetupRuns(() => join(root, 'pending-runs.json'))
    try {
      pendingRuns.apply(BOT_A.id, 'owner', {
        action: 'start',
        mode: 'do-it-for-me',
        browserPageId: 'page-a-1'
      })
      expect(
        googleSetupWithholdsPageText(
          () => pendingRuns.list('with-pending'),
          { browserPageId: 'page-a-1', workspaceId: FOLDER_A, url: clientsUrl },
          { botWorkspace, isLoaded: () => pendingRuns.isLoaded() }
        )
      ).toBe(true)
      expect(
        googleSetupWithholdsPageText(
          () => pendingRuns.list('with-pending'),
          { browserPageId: 'page-b-1', workspaceId: FOLDER_B, url: clientsUrl },
          { botWorkspace, isLoaded: () => pendingRuns.isLoaded() }
        )
      ).toBe(false)
    } finally {
      await pendingRuns.settled()
    }
  })

  it('tracks active-run index across pending start, in-flight cancel, settle, and Clients URL', async () => {
    const clientsUrl = 'https://console.cloud.google.com/auth/clients?project=demo'
    const botWorkspace = (id: string) => (id === BOT_A.id ? FOLDER_A : null)
    const root = mkdtempSync(join(tmpdir(), 'orca-google-active-index-'))
    cleanups.push(() => rmSync(root, { recursive: true, force: true }))

    // Pending start withholds immediately; pending stop stays withheld until settled, then clears
    // for no-URL checks while Clients URL still withholds the finished run.
    const runs = new GoogleSetupRuns(() => join(root, 'lifecycle-runs.json'))
    const check = (page: { browserPageId: string; workspaceId?: string; url?: string }) =>
      googleSetupWithholdsPageText(() => runs.list('with-pending'), page, {
        botWorkspace,
        isLoaded: () => runs.isLoaded(),
        activeRuns: () => runs.activeRuns()
      })
    try {
      await runs.load()
      expect(check({ browserPageId: 'page-a-1', workspaceId: FOLDER_A })).toBe(false)

      runs.apply(BOT_A.id, 'owner', {
        action: 'start',
        mode: 'do-it-for-me',
        browserPageId: 'page-a-1'
      })
      expect(check({ browserPageId: 'page-a-1', workspaceId: FOLDER_A })).toBe(true)
      expect(check({ browserPageId: 'page-b-1', workspaceId: FOLDER_B })).toBe(false)
      await runs.settled()
      expect(check({ browserPageId: 'page-a-1', workspaceId: FOLDER_A })).toBe(true)

      runs.apply(BOT_A.id, 'owner', { action: 'cancel' })
      // In-flight cancel keeps the durable active run withheld until disk write lands.
      expect(check({ browserPageId: 'page-a-1', workspaceId: FOLDER_A })).toBe(true)
      await runs.settled()
      expect(check({ browserPageId: 'page-a-1', workspaceId: FOLDER_A })).toBe(false)
      expect(check({ browserPageId: 'page-a-1', workspaceId: FOLDER_A, url: clientsUrl })).toBe(
        true
      )
    } finally {
      await runs.settled()
    }
  })
})
