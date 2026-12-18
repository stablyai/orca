// Performance contract for STA-28329 (#68759 regression):
// Paired tab inventory must project W workspaces x P sidecar pages in O(W + P) — never O(W * P) —
// with O(1) PID liveness probes per synchronous pass and O(pages_in_workspace) single-workspace lookups.
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  asProfileSessionStore,
  type SessionStore
} from '../../../runtime/terminal/layout/profile-session-store.test-fixture'
import {
  BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY,
  BROWSER_SCREENCAST_RUNTIME_CAPABILITY
} from '../../../../shared/browser/runtime/browser-runtime-capabilities'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import * as browserMetadataRedaction from '../../../../shared/browser/browser-metadata-redaction'
import * as serveBundleCoordination from '../../../../shared/remote-runtime/serve-supervisor/serve-bundle-coordination'
import { setRuntimeBrowserCommandsFactory } from '../../../runtime/browser/installation/runtime-browser-commands-factory'
import { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import * as sidecarClient from '../orcad-sidecar-runtime-client'
import * as sidecarLaunch from './electron-sidecar-launch'
import * as sidecarProfile from './electron-sidecar-profile'
import { ElectronServeBrowserProcess } from './electron-serve-browser-process'
import { projectSidecarSessionTabs } from './electron-sidecar-session-tabs'
import { ElectronSidecarTabRegistry } from './electron-sidecar-tab-registry'

const WORKSPACE_COUNT = 50
const PAGES_PER_WORKSPACE = 2
const TOTAL_PAGES = WORKSPACE_COUNT * PAGES_PER_WORKSPACE

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  setRuntimeBrowserCommandsFactory(null)
})

function countSidecarRegistryVisits(): { read: () => number; reset: () => void } {
  let visits = 0
  const origAllPages = ElectronSidecarTabRegistry.prototype.allPages
  vi.spyOn(ElectronSidecarTabRegistry.prototype, 'allPages').mockImplementation(function (
    this: ElectronSidecarTabRegistry
  ) {
    const inner = origAllPages.call(this)
    return (function* () {
      for (const page of inner) {
        visits += 1
        yield page
      }
    })()
  })
  const origPagesForWorktree = ElectronSidecarTabRegistry.prototype.pagesForWorktree
  vi.spyOn(ElectronSidecarTabRegistry.prototype, 'pagesForWorktree').mockImplementation(function (
    this: ElectronSidecarTabRegistry,
    worktreeId: string
  ) {
    const inner = origPagesForWorktree.call(this, worktreeId)
    visits += inner.size
    return inner
  })
  return {
    read: () => visits,
    reset: () => {
      visits = 0
    }
  }
}

async function setupFleet() {
  const workspaces = Array.from({ length: WORKSPACE_COUNT }, (_, i) => ({
    id: folderWorkspaceKey(`ws-${i}`),
    path: `/tmp/ws-${i}`,
    isMain: true,
    isFolder: true
  }))
  const workspaceById = new Map<string, (typeof workspaces)[number]>(
    workspaces.map((w) => [w.id, w])
  )

  let nextSidecarId = 0
  vi.spyOn(sidecarProfile, 'launchOnElectronSidecarProfile').mockImplementation(
    async (_dir, launch) => {
      await launch({ path: '/tmp/fake-sidecar-profile', persistent: true })
    }
  )
  vi.spyOn(sidecarLaunch, 'launchElectronSidecarRuntime').mockResolvedValue({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub avoids spawning Electron.
    child: { pid: process.pid, exitCode: null, signalCode: null } as never,
    metadata: {
      runtimeId: 'sidecar-perf-rt',
      pid: process.pid,
      transports: [],
      authToken: 'secret',
      startedAt: 1_700_000_000_000
    },
    capabilities: [
      'browser.headless.v1',
      BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
      BROWSER_SCREENCAST_LOCAL_STREAM_RUNTIME_CAPABILITY
    ]
  })
  vi.spyOn(sidecarClient, 'sendOrcadSidecarRequest').mockImplementation(async (_meta, method) => {
    if (method === 'browser.tabCreate') {
      return { browserPageId: `sidecar-${++nextSidecarId}` }
    }
    if (method === 'browser.tabClose') {
      return { closed: true }
    }
    if (method === 'browser.goto') {
      return { url: 'http://localhost:3000/updated', title: 'Updated' }
    }
    return {}
  })

  const processHandle = new ElectronServeBrowserProcess('/bin/echo', '/tmp/fake-orcad')
  await processHandle.start()

  setRuntimeBrowserCommandsFactory((host) => processHandle.createCommands(host), {
    supportsEngineCapability: (cap) => processHandle.sidecarWith(cap) !== null,
    listEngineSessionTabs: (worktreeId) => processHandle.sessionTabsForWorktree(worktreeId),
    createEngineSessionTabsReader: () => processHandle.createSessionTabsReader(),
    headless: true,
    clientHostingWithoutEngine: true,
    limitsClientPagesToDefaultProfile: true,
    isAvailable: () => processHandle.isAvailable()
  })

  const tabsByWorktree = Object.fromEntries(workspaces.map((w) => [w.id, []]))
  const sessionStore: SessionStore = {}
  const sessions = asProfileSessionStore(sessionStore, 'local')
  sessions.set({ ...sessions.get('local'), tabsByWorktree }, 'local')
  const store = {
    ...sessionStore,
    getBots: () => [],
    getRepos: () => [],
    getRepo: () => undefined,
    getFolderWorkspace: (id: string) => {
      const ws = workspaceById.get(folderWorkspaceKey(id))
      return ws ? { id, isArchived: false } : undefined
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal store double for headless runtime.
  const runtime = new OrcaRuntimeService(store as never)
  vi.spyOn(runtime, 'resolveBrowserWorkspace').mockImplementation(async (selector) => {
    const id = selector.startsWith('id:') ? selector.slice(3) : selector
    const ws = workspaceById.get(id)
    if (!ws) {
      throw new Error(`Unknown workspace: ${selector}`)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test only needs resolved workspace identity.
    return ws as never
  })
  vi.spyOn(runtime, 'resolveWorkspaceSelector').mockImplementation(async (selector) => {
    const id = selector.startsWith('id:') ? selector.slice(3) : selector
    const ws = workspaceById.get(id)
    if (!ws) {
      throw new Error(`Unknown workspace: ${selector}`)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test only needs resolved workspace identity.
    return ws as never
  })
  vi.spyOn(runtime, 'resolveBrowserNetworkExecutionHostForWorktree').mockResolvedValue({
    kind: 'native',
    runtimeId: runtime.getRuntimeId(),
    revision: 1
  })

  const pageIdsByWorkspace = new Map<string, string[]>()
  for (const ws of workspaces) {
    const ids: string[] = []
    for (let p = 0; p < PAGES_PER_WORKSPACE; p += 1) {
      const created = await runtime.browserTabCreate({
        url: `http://localhost:3000/${ws.id}/page-${p}`,
        worktree: ws.id
      })
      ids.push(created.browserPageId)
    }
    pageIdsByWorkspace.set(ws.id, ids)
  }

  return { runtime, workspaces, pageIdsByWorkspace }
}

describe('orcad sidecar browser tab inventory scaling (STA-28329)', () => {
  it('indexes sidecar pages by worktree so cold full sweeps visit O(P) and single-workspace reads visit O(pages_in_workspace)', () => {
    const registry = new ElectronSidecarTabRegistry()
    for (let w = 0; w < WORKSPACE_COUNT; w += 1) {
      for (let p = 0; p < PAGES_PER_WORKSPACE; p += 1) {
        registry.register(`sidecar-${w}-${p}`, `pub-${w}-${p}`, `ws-${w}`, {
          url: `http://localhost:3000/ws-${w}/page-${p}`,
          title: `Page ${w}-${p}`
        })
      }
    }

    const visits = countSidecarRegistryVisits()
    const redactSpy = vi.spyOn(browserMetadataRedaction, 'redactBrowserMetadata')

    // Cold single-workspace lookup visits only that workspace's 2 pages (not all 100).
    const singleCold = projectSidecarSessionTabs(registry, 'ws-0')
    expect(singleCold.map((tab) => tab.browserPageId)).toEqual(['pub-0-0', 'pub-0-1'])
    expect(singleCold.map((tab) => tab.isActive)).toEqual([false, true])
    expect(visits.read()).toBe(2)
    expect(redactSpy).toHaveBeenCalledTimes(2)

    // Cold sweep across remaining 49 workspaces visits 98 pages (total 100 across all 50, not 5,000).
    for (let w = 1; w < WORKSPACE_COUNT; w += 1) {
      expect(projectSidecarSessionTabs(registry, `ws-${w}`)).toHaveLength(PAGES_PER_WORKSPACE)
    }
    expect(visits.read()).toBe(TOTAL_PAGES)
    expect(redactSpy).toHaveBeenCalledTimes(TOTAL_PAGES)

    // Repeat full sweep hits cached projections with 0 page visits and 0 redactions.
    visits.reset()
    redactSpy.mockClear()
    for (let w = 0; w < WORKSPACE_COUNT; w += 1) {
      expect(projectSidecarSessionTabs(registry, `ws-${w}`)).toHaveLength(PAGES_PER_WORKSPACE)
    }
    expect(visits.read()).toBe(0)
    expect(redactSpy).toHaveBeenCalledTimes(0)

    // Mutating ws-0 invalidates only ws-0; re-reading ws-0 visits 2 pages, ws-1 visits 0.
    expect(registry.updateMetadata('pub-0-0', { title: 'Renamed' })).toBe(true)
    registry.setActive(registry.require('pub-0-0', 'ws-0'))
    visits.reset()
    redactSpy.mockClear()
    const updatedWs0 = projectSidecarSessionTabs(registry, 'ws-0')
    expect(updatedWs0[0]).toMatchObject({
      browserPageId: 'pub-0-0',
      title: 'Renamed',
      isActive: true
    })
    expect(updatedWs0[1]).toMatchObject({ browserPageId: 'pub-0-1', isActive: false })
    expect(projectSidecarSessionTabs(registry, 'ws-1')).toHaveLength(PAGES_PER_WORKSPACE)
    expect(visits.read()).toBe(2)
    expect(redactSpy).toHaveBeenCalledTimes(2)

    // Re-registering an existing publicPageId on a different workspace cleans up the old bucket.
    registry.register('sidecar-moved', 'pub-0-0', 'ws-1', { url: 'http://localhost:3000/moved' })
    expect(projectSidecarSessionTabs(registry, 'ws-0').map((t) => t.browserPageId)).toEqual([
      'pub-0-1'
    ])
    expect(projectSidecarSessionTabs(registry, 'ws-1').map((t) => t.browserPageId)).toEqual([
      'pub-1-0',
      'pub-1-1',
      'pub-0-0'
    ])
  })

  it('projects full paired inventory with O(1) PID probes per pass and O(W + P) work across 50 workspaces', async () => {
    vi.useFakeTimers()
    const { runtime, workspaces, pageIdsByWorkspace } = await setupFleet()
    const visits = countSidecarRegistryVisits()
    const isAliveSpy = vi.spyOn(serveBundleCoordination, 'isProcessAlive')
    const redactSpy = vi.spyOn(browserMetadataRedaction, 'redactBrowserMetadata')

    // Full inventory pass (BEFORE: 15,000 page visits, 300 isProcessAlive calls, 400 redacts).
    const allFrames = await runtime.listAllMobileSessionTabs()
    expect(allFrames).toHaveLength(WORKSPACE_COUNT)
    expect(
      allFrames.reduce(
        (sum, frame) => sum + frame.tabs.filter((t) => t.type === 'browser').length,
        0
      )
    ).toBe(TOTAL_PAGES)
    expect(visits.read()).toBe(0)
    expect(isAliveSpy).toHaveBeenCalledTimes(2)
    expect(redactSpy).toHaveBeenCalledTimes(TOTAL_PAGES)

    // Mutate one workspace and project only that workspace (BEFORE: 400 page visits, 8 isProcessAlive calls).
    const ws0 = workspaces[0]!.id
    const ws0Page0 = pageIdsByWorkspace.get(ws0)![0]!
    await runtime.browserGoto({
      worktree: ws0,
      page: ws0Page0,
      url: 'http://localhost:3000/updated'
    })
    visits.reset()
    isAliveSpy.mockClear()
    redactSpy.mockClear()
    const single = await runtime.listMobileSessionTabs(`id:${ws0}`)
    const singleBrowserTabs = single.tabs.filter((t) => t.type === 'browser')
    expect(singleBrowserTabs).toHaveLength(PAGES_PER_WORKSPACE)
    expect(singleBrowserTabs.find((t) => t.browserPageId === ws0Page0)?.url).toBe(
      'http://localhost:3000/updated'
    )
    expect(visits.read()).toBe(0)
    expect(isAliveSpy).toHaveBeenCalledTimes(2)
    expect(redactSpy).toHaveBeenCalledTimes(4)

    // Close one page and verify removal is immediately reflected in client projection.
    await runtime.browserTabClose({ worktree: ws0, page: ws0Page0 })
    const afterClose = await runtime.listMobileSessionTabs(`id:${ws0}`)
    expect(afterClose.tabs.filter((t) => t.type === 'browser').map((t) => t.browserPageId)).toEqual(
      [pageIdsByWorkspace.get(ws0)![1]]
    )
  })
})
