// Performance contract for STA-28329 (#68759 regression):
// Paired tab inventory must project W workspaces x P sidecar pages in O(W + P) — never O(W * P) —
// with O(1) PID liveness probes per synchronous pass and O(pages_in_workspace) single-workspace lookups.
import { afterEach, describe, expect, it, vi } from 'vitest'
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
import { ElectronSidecarTabRegistry } from './electron-sidecar-tab-registry'
import { inMemoryLayoutSession } from './in-memory-layout-session.test-fixture'
import { withInMemorySessions } from '../../../runtime/construction/test-context/in-memory-session-store-fixture'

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
    child: { pid: process.pid, exitCode: null, signalCode: null, once: () => {} } as never,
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

  const layout = inMemoryLayoutSession({
    tabsByWorktree: Object.fromEntries(workspaces.map((w) => [w.id, []]))
  })
  const store = {
    getBots: () => [],
    getRepos: () => [],
    getProjectGroups: () => [],
    getRepo: () => undefined,
    getWorkspaceSession: layout.read,
    parts: { sessionSnapshots: { setWorkspaceSession: layout.write } },
    applyLayoutCommand: layout.apply,
    getFolderWorkspace: (id: string) => {
      const ws = workspaceById.get(folderWorkspaceKey(id))
      return ws ? { id, isArchived: false } : undefined
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal store double for headless runtime.
  const runtime = new OrcaRuntimeService(withInMemorySessions(store) as never)
  vi.spyOn(runtime.parts.catalog.workspaceSelection, 'resolveForBrowser').mockImplementation(
    async (selector) => {
      const id = selector.startsWith('id:') ? selector.slice(3) : selector
      const ws = workspaceById.get(id)
      if (!ws) {
        throw new Error(`Unknown workspace: ${selector}`)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test only needs resolved workspace identity.
      return ws as never
    }
  )
  vi.spyOn(runtime.parts.catalog, 'resolveWorkspaceSelector').mockImplementation(
    async (selector) => {
      const id = selector.startsWith('id:') ? selector.slice(3) : selector
      const ws = workspaceById.get(id)
      if (!ws) {
        throw new Error(`Unknown workspace: ${selector}`)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test only needs resolved workspace identity.
      return ws as never
    }
  )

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
  it('projects full paired inventory with O(1) PID probes per pass and O(W + P) work across 50 workspaces', async () => {
    vi.useFakeTimers()
    const { runtime, workspaces, pageIdsByWorkspace } = await setupFleet()
    const visits = countSidecarRegistryVisits()
    const isAliveSpy = vi.spyOn(serveBundleCoordination, 'isProcessAlive')
    const redactSpy = vi.spyOn(browserMetadataRedaction, 'redactBrowserMetadata')

    // Full inventory pass (BEFORE: 15,000 page visits, 300 isProcessAlive calls, 400 redacts).
    const allFrames = await runtime.sessionTabsInventory.listAll()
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
