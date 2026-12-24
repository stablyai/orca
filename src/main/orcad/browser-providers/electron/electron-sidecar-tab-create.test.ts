import { afterEach, describe, expect, it, vi } from 'vitest'
import { BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY } from '../../../../shared/browser/runtime/browser-runtime-capabilities'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { RuntimeBrowserCommandHost } from '../../../runtime/browser/commands/browser-command-contracts'
import { ServeBrowserTabs } from '../../../runtime/browser/headless/serve-browser-tabs'
import { ElectronServeBrowserProcess } from './electron-serve-browser-process'
import { ElectronSidecarDefaultProfileCache } from './electron-sidecar-default-profile'
import { inMemoryLayoutSession } from './in-memory-layout-session.test-fixture'
import * as sidecarClient from '../orcad-sidecar-runtime-client'

afterEach(() => {
  vi.restoreAllMocks()
})

const WT = 'repo-1::/work/one'
const DESKTOP_PAGE_ID = 'desktop-page-1'

/** A windowless orcad whose saved workspace main's real layout commands write. */
function orcadWithSidecar() {
  const layout = inMemoryLayoutSession()
  const savedPageIds = () => layout.savedBrowserPageIds(WT)
  const serveBrowserTabs = new ServeBrowserTabs({
    backend: () => null,
    windowless: () => true,
    livePageIds: () => new Set(),
    savedWorktreeIds: () => [WT],
    session: layout.read,
    hostId: () => LOCAL_EXECUTION_HOST_ID,
    save: (_worktreeId, next) => layout.write(next),
    applyLayout: layout.apply
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sidecar creates read only these host members.
  const host = {
    resolveBrowserWorkspace: async () => ({ id: WT }),
    serveBrowserTabs,
    notifyHeadlessBrowserSessionTabsChanged: () => {},
    retireRuntimeOwnedBrowserSessionTab: (worktreeId: string, pageId: string) =>
      serveBrowserTabs.closed(worktreeId, pageId),
    getAgentBrowserBridge: () => null,
    markHeadlessBrowserSessionTabActive: async () => {}
  } as unknown as RuntimeBrowserCommandHost

  // The process captures the transport when constructed.
  const pageIdsSavedAtSidecarCreate: string[][] = []
  const sidecarMethods: string[] = []
  vi.spyOn(sidecarClient, 'sendOrcadSidecarRequest').mockImplementation(async (_meta, method) => {
    sidecarMethods.push(method)
    if (method === 'browser.tabCreate') {
      pageIdsSavedAtSidecarCreate.push(savedPageIds())
      return { browserPageId: 'sidecar-minted-1' }
    }
    return {}
  })
  const sidecar = new ElectronServeBrowserProcess('/bin/echo', '/tmp/fake-orcad')
  sidecar['metadata'] = {
    runtimeId: 'sidecar-rt',
    pid: process.pid,
    transports: [],
    authToken: 'secret',
    startedAt: 1_700_000_000_000
  }
  sidecar['sidecarCapabilities'] = [
    'browser.headless.v1',
    BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY
  ]
  return {
    commands: sidecar.createCommands(host),
    savedPageIds,
    pageIdsSavedAtSidecarCreate,
    sidecarMethods,
    restartSidecar: () => sidecar['tabs'].clear()
  }
}

describe('orcad Electron sidecar browser tab create', () => {
  it("saves a paired desktop's streamed tab in the workspace layout under the desktop's page id before the sidecar starts it", async () => {
    const orcad = orcadWithSidecar()

    const created = await orcad.commands.browserTabCreate(
      { worktree: `id:${WT}`, url: 'https://example.test/', page: DESKTOP_PAGE_ID },
      { pairedDeviceId: 'desktop-1' }
    )

    // Frame-drawn desktops draw only layout tabs; an unlisted one is dropped as if the user closed it.
    expect(created.browserPageId).toBe(DESKTOP_PAGE_ID)
    expect(orcad.pageIdsSavedAtSidecarCreate).toEqual([[DESKTOP_PAGE_ID]])
    expect(orcad.savedPageIds()).toEqual([DESKTOP_PAGE_ID])
  })

  it('closes a saved tab whose sidecar page is gone, so a restart leaves no unclosable tab', async () => {
    const orcad = orcadWithSidecar()
    await orcad.commands.browserTabCreate(
      { worktree: `id:${WT}`, url: 'https://example.test/', page: DESKTOP_PAGE_ID },
      { pairedDeviceId: 'desktop-1' }
    )
    orcad.restartSidecar()

    const closed = await orcad.commands.browserTabClose({
      worktree: `id:${WT}`,
      page: DESKTOP_PAGE_ID
    })

    expect(closed).toEqual({ closed: true })
    expect(orcad.savedPageIds()).toEqual([])
    expect(orcad.sidecarMethods).toEqual(['browser.profileList', 'browser.tabCreate'])
  })

  it('waits for in-flight profile deletes before resolving or caching the default profile', async () => {
    const cache = new ElectronSidecarDefaultProfileCache()
    const meta = { runtimeId: 'rt', pid: 1, transports: [], authToken: 't', startedAt: 1 }
    let hostDefault: string | null = 'work'
    let finishDelete!: (res: { deleted: boolean }) => void
    const del = cache.trackRpc('browserProfileDelete', () => new Promise((r) => (finishDelete = r)))
    await cache.trackRpc('browserProfileList', async () => ({ defaultProfileId: hostDefault }))
    const calls: string[] = []
    const resolved = cache.resolve(
      meta,
      true,
      async (_m, m) => (calls.push(m), { defaultProfileId: hostDefault })
    )
    await Promise.resolve()
    expect(calls).toEqual([])
    hostDefault = null
    finishDelete({ deleted: true })
    await del
    expect(await resolved).toBeNull()
    expect(calls).toEqual(['browser.profileList'])
  })
})
