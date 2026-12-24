import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { IpcMainInvokeEvent } from 'electron'
import { hostWorktreeTarget } from '../../shared/worktree/host-qualified-identity'
import {
  closeTestStores,
  createStore,
  makeRepo,
  testState
} from '../persistence/persistence-test-harness'
import { joinRepoWorktreeRows } from '../runtime/workspaces/catalog/repo-worktree-row-resolution'
import {
  getRuntimeFolderWorkspaceInstanceId,
  mergeRuntimeFolderWorkspace
} from '../runtime/workspaces/catalog/runtime-folder-workspace'
import { advertisedUrlWatcher, AdvertisedUrlWatcher } from './advertised-url-watcher'
import { scanWorkspacePortsOnExecutionHost } from './workspace-port-execution-host'
import * as portAttribution from './local-workspace-port-attribution'
import {
  getCachedStoreWorkspacePortProbes,
  getStoreWorkspacePortProbes,
  hasStoreWorkspacePortProbe,
  killWorkspacePort
} from './workspace-port-ownership'
import { ALIAS_REFRESH_INTERVAL_MS } from './workspace-port-probe-cache'
import { registerWorkspacePortIpcHandlers } from '../ipc/ports/workspace-ports'
import { scanWorkspacePorts } from './local-workspace-port-scanner'
import * as platformScanner from './local-workspace-platform-port-scanner'
import type { PlatformListeningPortScan } from './local-workspace-port-scan-state'
import type { IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'

const {
  attributePortsToWorkspaces,
  reconcileAdvertisedUrls,
  refreshMissingTrackedWorktreeAliases,
  resolveCachedWorkspacePortProbes,
  resolveWorkspacePortProbes
} = portAttribution

let workDir: string

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-port-cache-store-'))
  workDir = mkdtempSync(join(tmpdir(), 'orca-port-cache-fs-'))
})

afterEach(async () => {
  vi.restoreAllMocks()
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
  rmSync(workDir, { recursive: true, force: true })
})

describe('workspace-port-probe-cache', () => {
  it('reuses probes, key, aliases and path index across unchanged and non-structural writes, then invalidates and prunes on structural changes', async () => {
    const store = createStore()
    const repoPath = join(workDir, 'repo-1')
    const wt1 = join(workDir, 'wt-1')
    const wt2 = join(workDir, 'wt-2')
    mkdirSync(repoPath, { recursive: true })
    mkdirSync(wt1, { recursive: true })
    mkdirSync(wt2, { recursive: true })

    store.addRepo(makeRepo({ id: 'repo-1', path: repoPath }))
    const target1 = hostWorktreeTarget({ id: `repo-1::${wt1}`, hostId: 'local' })
    store.setWorktreeMeta(target1, { displayName: 'Worktree One' })

    const snap1 = getCachedStoreWorkspacePortProbes(store)
    expect(hasStoreWorkspacePortProbe(store, target1.id)).toBe(true)

    const resolved1 = await resolveCachedWorkspacePortProbes(snap1, 1_000)
    expect(resolved1.complete).toBe(true)
    expect(snap1.aliases.has(wt1)).toBe(true)
    const index1 = resolved1.getIndex()

    // Non-structural metadata churn (unread, timestamps) and unrelated settings keep revision and index hot.
    store.setWorktreeMeta(target1, { isUnread: true, lastActivityAt: 123 })
    store.updateSettings({ theme: 'dark' })

    const snap2 = getCachedStoreWorkspacePortProbes(store)
    expect(snap2).toBe(snap1)
    expect(snap2.revision).toBe(snap1.revision)
    expect(snap2.cacheKey).toBe(snap1.cacheKey)

    const resolved2 = await resolveCachedWorkspacePortProbes(snap2, 60_000)
    expect(resolved2.getIndex()).toBe(index1)
    expect(resolved2.complete).toBe(true)

    // Wildcard and literal scope names must never collide with unscoped cacheKey.
    expect(getCachedStoreWorkspacePortProbes(store, '*').cacheKey).not.toBe(snap1.cacheKey)
    expect(getCachedStoreWorkspacePortProbes(store, 'all').cacheKey).not.toBe(snap1.cacheKey)

    // Renaming displayName bumps revision and rebuilds probes while keeping existing path aliases.
    store.setWorktreeMeta(target1, { displayName: 'Renamed One' })
    const snap3 = getCachedStoreWorkspacePortProbes(store)
    expect(snap3.revision).toBeGreaterThan(snap1.revision)
    expect(snap3.cacheKey).not.toBe(snap1.cacheKey)
    expect(getStoreWorkspacePortProbes(store)[0]?.displayName).toBe('Renamed One')
    expect(snap3.aliases.has(wt1)).toBe(true)

    // Adding a second worktree bumps revision; removing the first prunes its path from aliases.
    const target2 = hostWorktreeTarget({ id: `repo-1::${wt2}`, hostId: 'local' })
    store.setWorktreeMeta(target2, { displayName: 'Worktree Two' })
    const snap4 = getCachedStoreWorkspacePortProbes(store)
    await resolveCachedWorkspacePortProbes(snap4, 65_000)
    expect(snap4.aliases.has(wt1)).toBe(true)
    expect(snap4.aliases.has(wt2)).toBe(true)

    store.removeWorktreeMeta(target1)
    const snap5 = getCachedStoreWorkspacePortProbes(store)
    expect(snap5.worktreeIds.has(target1.id)).toBe(false)
    expect(snap5.worktreeIds.has(target2.id)).toBe(true)
    expect(snap5.aliases.has(wt1)).toBe(false)
    expect(snap5.aliases.has(wt2)).toBe(true)
  })

  it.skipIf(process.platform === 'win32')(
    'refreshes repointed symlink aliases on the slow cadence, invalidates retained and repo snapshots, and keeps requireMetadata fresh',
    async () => {
      const store = createStore()
      const realTargetA = join(workDir, 'real-a')
      const realTargetB = join(workDir, 'real-b')
      const linkPath = join(workDir, 'linked-wt')
      mkdirSync(realTargetA, { recursive: true })
      mkdirSync(realTargetB, { recursive: true })
      symlinkSync(realTargetA, linkPath)

      store.addRepo(makeRepo({ id: 'repo-1', path: workDir }))
      const target = hostWorktreeTarget({ id: `repo-1::${linkPath}`, hostId: 'local' })
      store.setWorktreeMeta(target, { displayName: 'Linked' })

      const fullSnap = getCachedStoreWorkspacePortProbes(store)
      const repoSnap = getCachedStoreWorkspacePortProbes(store, 'repo-1')
      const t0 = 1_000_000
      const first = await resolveCachedWorkspacePortProbes(fullSnap, t0)
      expect(first.complete).toBe(true)
      const firstIndex = first.getIndex()
      const firstRepoIndex = repoSnap.getOrBuildIndex()

      const canonicalA = realpathSync(realTargetA)
      const canonicalB = realpathSync(realTargetB)
      const attributedA = attributePortsToWorkspaces(
        [{ host: '127.0.0.1', port: 3000, pid: 10, cwd: canonicalA }],
        fullSnap.normalized,
        first.getIndex
      )
      expect(attributedA[0]?.owner?.worktreeId).toBe(target.id)

      // Repoint symlink on disk without changing store state.
      unlinkSync(linkPath)
      symlinkSync(realTargetB, linkPath)

      // Before the slow refresh cadence, cached resolution reuses the index, while requireFresh sees target B immediately.
      const beforeRefresh = await resolveCachedWorkspacePortProbes(fullSnap, t0 + 60_000)
      expect(beforeRefresh.getIndex()).toBe(firstIndex)

      const fresh = await resolveWorkspacePortProbes(fullSnap.probes, true)
      const freshAttributed = attributePortsToWorkspaces(
        [{ host: '127.0.0.1', port: 3000, pid: 10, cwd: canonicalB }],
        fresh.probes
      )
      expect(freshAttributed[0]?.owner?.worktreeId).toBe(target.id)

      // Retained snapshot from an older revision must also see the new alias generation after expiry.
      store.setWorktreeMeta(target, { displayName: 'Linked Renamed' })
      const newerSnap = getCachedStoreWorkspacePortProbes(store)
      const afterRefresh = await resolveCachedWorkspacePortProbes(
        newerSnap,
        t0 + ALIAS_REFRESH_INTERVAL_MS
      )
      expect(afterRefresh.complete).toBe(true)
      expect(afterRefresh.getIndex()).not.toBe(firstIndex)
      expect(fullSnap.isAliasesFresh(t0 + ALIAS_REFRESH_INTERVAL_MS)).toBe(false)
      expect(fullSnap.getOrBuildIndex()).not.toBe(firstIndex)
      expect(repoSnap.getOrBuildIndex()).not.toBe(firstRepoIndex)

      const attributedAfter = attributePortsToWorkspaces(
        [
          { host: '127.0.0.1', port: 3000, pid: 10, cwd: canonicalA },
          { host: '127.0.0.1', port: 3001, pid: 11, cwd: canonicalB }
        ],
        newerSnap.normalized,
        afterRefresh.getIndex
      )
      expect(attributedAfter[0]?.owner).toBeUndefined()
      expect(attributedAfter[1]?.owner?.worktreeId).toBe(target.id)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'does not build a path index when no port has metadata at N and 10N, and avoids stale-symlink URL eviction',
    async () => {
      for (const count of [20, 200]) {
        const store = createStore()
        const realDir = join(workDir, `real-${count}`)
        const realNext = join(workDir, `real-next-${count}`)
        mkdirSync(realDir, { recursive: true })
        mkdirSync(realNext, { recursive: true })
        store.addRepo(makeRepo({ id: `repo-${count}`, path: workDir }))
        for (let i = 0; i < count; i += 1) {
          const link = join(workDir, `link-${count}-${i}`)
          symlinkSync(realDir, link)
          store.setWorktreeMeta(
            hostWorktreeTarget({ id: `repo-${count}::${link}`, hostId: 'local' }),
            { displayName: `wt-${i}` }
          )
        }
        const snapshot = getCachedStoreWorkspacePortProbes(store)
        const buildSpy = vi.spyOn(snapshot, 'getOrBuildIndex')

        // Cold discovery + 10-minute expiry with empty or metadata-free ports must build 0 indexes.
        const cold = await resolveCachedWorkspacePortProbes(snapshot, 1_000)
        attributePortsToWorkspaces([], snapshot.normalized, cold.getIndex)
        attributePortsToWorkspaces(
          [{ host: '127.0.0.1', port: 8080, pid: 1 }],
          snapshot.normalized,
          cold.getIndex
        )
        const expired = await resolveCachedWorkspacePortProbes(
          snapshot,
          1_000 + ALIAS_REFRESH_INTERVAL_MS
        )
        attributePortsToWorkspaces([], snapshot.normalized, expired.getIndex)
        expect(buildSpy).toHaveBeenCalledTimes(0)

        // Metadata-bearing port builds the index once and attributes accurately.
        const attributed = attributePortsToWorkspaces(
          [{ host: '127.0.0.1', port: 3000, pid: 42, cwd: realpathSync(realDir) }],
          snapshot.normalized,
          expired.getIndex
        )
        expect(buildSpy).toHaveBeenCalledTimes(1)
        expect(attributed[0]?.owner?.repoId).toBe(`repo-${count}`)
      }

      // Repointing a symlink beneath another tracked workspace (nested parent) must still refresh and preserve the URL.
      const store = createStore()
      const parentWorkspace = join(workDir, 'parent-ws')
      const targetA = join(workDir, 'tracked-a')
      const targetB = join(parentWorkspace, 'tracked-b')
      const trackedLink = join(workDir, 'tracked-link')
      mkdirSync(parentWorkspace, { recursive: true })
      mkdirSync(targetA, { recursive: true })
      mkdirSync(targetB, { recursive: true })
      symlinkSync(targetA, trackedLink)
      store.addRepo(makeRepo({ id: 'repo-tracked', path: workDir }))
      const parentId = `repo-tracked::${parentWorkspace}`
      const worktreeId = `repo-tracked::${trackedLink}`
      store.setWorktreeMeta(hostWorktreeTarget({ id: parentId, hostId: 'local' }), {
        displayName: 'Parent'
      })
      store.setWorktreeMeta(hostWorktreeTarget({ id: worktreeId, hostId: 'local' }), {
        displayName: 'Tracked'
      })

      const watcher = new AdvertisedUrlWatcher({ now: () => 1_000 })
      watcher.bindPty('pty-1', worktreeId)
      watcher.ingest('pty-1', 'ready at http://tracked.local:5173\n', 1_000)
      expect(watcher.lookup(worktreeId, 5173, 777)?.origin).toBe('http://tracked.local:5173')

      const snapshot = getCachedStoreWorkspacePortProbes(store)
      vi.spyOn(platformScanner, 'scanPlatformListeningPorts')
        .mockResolvedValueOnce({
          ports: [{ host: '127.0.0.1', port: 5173, pid: 777, cwd: realpathSync(targetA) }],
          metadataAvailable: true
        })
        .mockResolvedValueOnce({
          ports: [{ host: '127.0.0.1', port: 5173, pid: 777, cwd: realpathSync(targetB) }],
          metadataAvailable: true
        })

      const scan1 = await scanWorkspacePorts(snapshot.probes, watcher, { probeCache: snapshot })
      expect(scan1.ports[0]?.kind).toBe('workspace')

      unlinkSync(trackedLink)
      symlinkSync(targetB, trackedLink)

      const scan2 = await scanWorkspacePorts(snapshot.probes, watcher, { probeCache: snapshot })
      expect(scan2.ports[0]).toMatchObject({
        kind: 'workspace',
        advertisedUrl: 'http://tracked.local:5173',
        owner: { worktreeId }
      })
      expect(watcher.lookup(worktreeId, 5173, 777)?.origin).toBe('http://tracked.local:5173')

      // A timed-out refresh must report complete: false even when a prior cached alias exists,
      // while scanWorkspacePorts still re-attributes when aliasChanged is true and complete is false.
      const timedOutRefresh = await refreshMissingTrackedWorktreeAliases(
        snapshot,
        [worktreeId],
        [
          {
            port: { host: '127.0.0.1', port: 5173, pid: 777, cwd: realpathSync(targetB) },
            owner: undefined
          }
        ],
        new Set(),
        2_000,
        0
      )
      expect(timedOutRefresh.complete).toBe(false)

      const reconcileBeforePartial = vi.spyOn(watcher, 'reconcileWorkspaces')
      vi.spyOn(platformScanner, 'scanPlatformListeningPorts').mockResolvedValueOnce({
        ports: [{ host: '127.0.0.1', port: 5173, pid: 777, cwd: realpathSync(targetA) }],
        metadataAvailable: true
      })
      unlinkSync(trackedLink)
      symlinkSync(targetA, trackedLink)
      const partialSpy = vi
        .spyOn(portAttribution, 'refreshMissingTrackedWorktreeAliases')
        .mockImplementationOnce(async () => {
          snapshot.recordAlias(trackedLink, realpathSync(targetA), 3_000)
          return { aliasChanged: true, complete: false }
        })
      const partialScan = await scanWorkspacePorts(snapshot.probes, watcher, {
        probeCache: snapshot
      })
      expect(partialSpy).toHaveBeenCalledTimes(1)
      expect(partialScan.ports[0]).toMatchObject({
        kind: 'workspace',
        owner: { worktreeId }
      })
      expect(reconcileBeforePartial).not.toHaveBeenCalled()
    }
  )

  it('reconciles only active listeners and tracked advertised URLs instead of every workspace', () => {
    const watcher = new AdvertisedUrlWatcher({ now: () => 1_000 })
    const scannedIds = new Set<string>()
    for (let i = 0; i < 200; i += 1) {
      scannedIds.add(`repo-1::/tmp/wt-${i}`)
    }
    const activeId = 'repo-1::/tmp/wt-5'
    const staleId = 'repo-1::/tmp/wt-42'
    const otherRepoId = 'repo-other::/tmp/wt-99'

    watcher.bindPty('pty-stale', staleId)
    watcher.ingest('pty-stale', 'ready on http://app.local:5173\n', 1_000)
    // Pin validatedListenerPid so absence on the next scan evicts immediately.
    expect(watcher.lookup(staleId, 5173, 9001)?.origin).toBe('http://app.local:5173')

    watcher.bindPty('pty-other', otherRepoId)
    watcher.ingest('pty-other', 'ready on http://other.local:5174\n', 1_000)
    expect(watcher.lookup(otherRepoId, 5174, 9002)?.origin).toBe('http://other.local:5174')

    const reconcileSpy = vi.spyOn(watcher, 'reconcileWorkspaces')
    reconcileAdvertisedUrls(
      [
        {
          port: { host: '127.0.0.1', port: 3000, pid: 7001 },
          owner: {
            worktreeId: activeId,
            repoId: 'repo-1',
            displayName: 'wt-5',
            path: '/tmp/wt-5',
            confidence: 'cwd'
          }
        }
      ],
      [],
      watcher,
      scannedIds
    )

    expect(reconcileSpy).toHaveBeenCalledTimes(1)
    const passed = reconcileSpy.mock.calls[0]?.[0]
    expect(passed?.size).toBe(2)
    expect(passed?.has(activeId)).toBe(true)
    expect(passed?.has(staleId)).toBe(true)
    expect(passed?.has(otherRepoId)).toBe(false)
    // Stale URL in scanned scope is evicted; out-of-scope worktree URL stays untouched.
    expect(watcher.lookup(staleId, 5173)).toBeUndefined()
    expect(watcher.lookup(otherRepoId, 5174)?.origin).toBe('http://other.local:5174')

    // On the next scan, the evicted 0-port worktree is no longer tracked, so only the active listener is reconciled.
    reconcileAdvertisedUrls(
      [
        {
          port: { host: '127.0.0.1', port: 3000, pid: 7001 },
          owner: {
            worktreeId: activeId,
            repoId: 'repo-1',
            displayName: 'wt-5',
            path: '/tmp/wt-5',
            confidence: 'cwd'
          }
        }
      ],
      [],
      watcher,
      scannedIds
    )
    expect(reconcileSpy.mock.calls[1]?.[0]?.size).toBe(1)
    expect(reconcileSpy.mock.calls[1]?.[0]?.has(activeId)).toBe(true)
  })

  it('rechecks the runtime catalog when removal overlaps probe discovery', async () => {
    const id = `repo::${workDir}`
    let catalog = [{ id, repoId: 'repo', displayName: 'App', path: workDir }]
    vi.spyOn(platformScanner, 'scanPlatformListeningPorts').mockResolvedValue({
      metadataAvailable: true,
      ports: [{ host: '127.0.0.1', port: 5173, pid: 42, cwd: workDir }]
    })
    const scan = scanWorkspacePortsOnExecutionHost('local', { getLocalProbes: async () => catalog })
    catalog = []
    advertisedUrlWatcher.forgetWorktree(id)
    expect((await scan).ports[0]?.kind).toBe('external')
    expect(advertisedUrlWatcher.getTrackedWorktreeIds().has(id)).toBe(false)
  })

  it('does not restore local listener evidence after a worktree disappears mid-scan', async () => {
    const watcher = new AdvertisedUrlWatcher()
    const id = `repo::${workDir}`
    const probe = { id, repoId: 'repo', displayName: 'App', path: workDir }
    const delayed = Promise.withResolvers<PlatformListeningPortScan>()
    vi.spyOn(platformScanner, 'scanPlatformListeningPorts').mockReturnValueOnce(delayed.promise)
    const scan = scanWorkspacePorts([probe], watcher)
    watcher.forgetWorktree(id)
    delayed.resolve({
      metadataAvailable: true,
      ports: [{ host: '127.0.0.1', port: 5173, pid: 42, cwd: workDir }]
    })
    expect((await scan).ports[0]?.kind).toBe('workspace')
    expect(watcher.hasLocalScanEvidence()).toBe(false)
  })

  function localListener() {
    const store = createStore()
    const target = hostWorktreeTarget({ id: `repo::${workDir}`, hostId: 'local' })
    store.addRepo(makeRepo({ id: 'repo', path: workDir }))
    store.setWorktreeMeta(target, { displayName: 'App', instanceId: 'initial' })
    const request = { pid: 42, port: 5173 }
    const listener = { host: '127.0.0.1', cwd: workDir, ...request }
    vi.spyOn(process, 'kill').mockReturnValue(true)
    return { store, target, request, listener }
  }

  it('excludes retained linked checkouts when a Git project reopens as a folder', () => {
    const store = createStore()
    const repo = makeRepo({ id: 'repo', kind: 'git', path: workDir })
    store.addRepo(repo)
    const linked = hostWorktreeTarget({ id: `repo::${join(workDir, 'linked')}`, hostId: 'local' })
    const root = hostWorktreeTarget({ id: `repo::${workDir}`, hostId: 'local' })
    store.setWorktreeMeta(linked, {})
    store.setWorktreeMeta(root, {})
    expect(hasStoreWorkspacePortProbe(store, linked.id)).toBe(true)

    store.updateRepo(repo, { kind: 'folder' })
    expect(getStoreWorkspacePortProbes(store)).toMatchObject([{ id: root.id, path: workDir }])
  })

  it('offers Stop for a shared repo ID only after Git confirms the local checkout', async () => {
    const store = createStore()
    const repo = makeRepo({ id: 'repo', kind: 'git', path: workDir })
    store.addRepo(repo)
    store.addRepo({ ...repo, executionHostId: 'runtime:pc' })
    const id = `repo::${workDir}`
    const git = { path: workDir, head: '', branch: '', isBare: false, isMainWorktree: true }
    const probes = (ok: boolean) =>
      joinRepoWorktreeRows(
        { store, listFolderWorkspaces: () => [] },
        repo,
        { ok, worktrees: [git] },
        store.getAllWorktreeMeta()
      )
    const request = { pid: 42, port: 5173 }
    vi.spyOn(process, 'kill').mockReturnValue(true)
    vi.spyOn(platformScanner, 'scanPlatformListeningPorts').mockResolvedValue({
      metadataAvailable: true,
      ports: [{ ...request, host: '127.0.0.1', cwd: workDir }]
    })

    const fallback = await scanWorkspacePorts(probes(false))
    expect(fallback.ports[0]).toMatchObject({ kind: 'workspace', owner: { worktreeId: id } })
    expect(fallback.ports[0]?.pid).toBeUndefined()
    expect(getStoreWorkspacePortProbes(store)).toEqual([])

    const verified = await scanWorkspacePorts(probes(true))
    expect(verified.ports[0]).toMatchObject({ kind: 'workspace', pid: 42 })
    expect(store.getWorktreeMetaForHost(id, 'runtime:pc')).toBeUndefined()
    expect(await killWorkspacePort(store, request, () => probes(true))).toEqual({ ok: true })
  })

  it('allows RPC Stop only while the stored folder still owns the runtime task root', async () => {
    const store = createStore()
    const repo = makeRepo({ kind: 'folder', path: join(workDir, 'project') })
    store.addRepo(repo)
    const id = getRuntimeFolderWorkspaceInstanceId(repo, '11111111-1111-4111-8111-111111111111')
    const target = hostWorktreeTarget({ id, hostId: 'local' })
    const root = join(workDir, 'task')
    mkdirSync(root)
    const meta = store.setWorktreeMeta(target, { taskFolderRoot: root })
    const runtime = mergeRuntimeFolderWorkspace(repo, id, meta)
    const request = { pid: 42, port: 5173 }
    vi.spyOn(process, 'kill').mockReturnValue(true)
    vi.spyOn(platformScanner, 'scanPlatformListeningPorts').mockResolvedValue({
      metadataAvailable: true,
      ports: [{ ...request, host: '127.0.0.1', cwd: root }]
    })
    expect(await killWorkspacePort(store, request, () => [runtime])).toEqual({ ok: true })
    store.setWorktreeMeta(target, { taskFolderRoot: join(workDir, 'moved') })
    expect((await killWorkspacePort(store, request, () => [runtime])).ok).toBe(false)
  })

  it.each(['target', 'other'])(
    'scopes a removal during Stop to the %s workspace',
    async (which) => {
      const { store, target, request, listener } = localListener()
      vi.spyOn(platformScanner, 'scanPlatformListeningPorts')
        .mockImplementationOnce(async () => {
          advertisedUrlWatcher.forgetWorktree(which === 'target' ? target.id : 'repo::/other')
          return { metadataAvailable: true, ports: [listener] }
        })
        .mockResolvedValue({ metadataAvailable: true, ports: [listener] })
      expect((await killWorkspacePort(store, request)).ok).toBe(which === 'other')
    }
  )

  it.each([
    [1000, 1000, true],
    [1000, 2000, false],
    [undefined, undefined, false]
  ] as const)(
    'checks a retitled listener against start times %s and %s',
    async (before, after, ok) => {
      const { store, listener } = localListener()
      // Keep the synthetic PID outside Linux's PID range so /proc cannot supply a start time.
      const server = { ...listener, pid: 2_147_483_647, socketId: '123' }
      vi.spyOn(platformScanner, 'scanPlatformListeningPorts')
        .mockResolvedValueOnce({
          metadataAvailable: true,
          ports: [
            { ...server, creationTimeMs: before, processName: 'node', commandLine: 'node vite' }
          ]
        })
        .mockResolvedValueOnce({
          metadataAvailable: true,
          ports: [
            { ...server, creationTimeMs: after, processName: 'vite', commandLine: 'vite ready' }
          ]
        })
      expect((await killWorkspacePort(store, server)).ok).toBe(ok)
    }
  )

  it.each([true, false])(
    'allows Stop after a cwd change only inside the workspace (%s)',
    async (inside) => {
      const { store, request, listener } = localListener()
      const server = {
        ...listener,
        socketId: '123',
        creationTimeMs: 1000,
        commandLine: `node "${join(workDir, 'server.js')}"`
      }
      const cwd = inside ? join(workDir, 'src') : join(workDir, '..', 'other')
      vi.spyOn(platformScanner, 'scanPlatformListeningPorts')
        .mockResolvedValueOnce({ metadataAvailable: true, ports: [server] })
        .mockResolvedValueOnce({ metadataAvailable: true, ports: [{ ...server, cwd }] })
      expect((await killWorkspacePort(store, request)).ok).toBe(inside)
    }
  )

  it('refuses Stop if a PID stops owning the port during the second catalog read', async () => {
    const { store, request, listener } = localListener()
    let listening = true
    vi.spyOn(platformScanner, 'scanPlatformListeningPorts').mockImplementation(async () => ({
      metadataAvailable: true,
      ports: listening ? [listener] : []
    }))
    let reads = 0
    const stop = await killWorkspacePort(store, request, async () => {
      if (++reads === 2) {
        listening = false
      }
      return getStoreWorkspacePortProbes(store)
    })
    expect(stop.ok).toBe(false)
  })

  it('refuses Stop when two matching listener observations together outlive the RPC', async () => {
    const { store, request, listener } = localListener()
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    vi.spyOn(platformScanner, 'scanPlatformListeningPorts').mockImplementation(async () => {
      now += 9_000
      return { metadataAvailable: true, ports: [listener] }
    })
    expect((await killWorkspacePort(store, request)).ok).toBe(false)
  })

  it('refuses Stop when the same workspace path changes instance during the final listener check', async () => {
    const { store, target, request, listener } = localListener()
    vi.spyOn(platformScanner, 'scanPlatformListeningPorts')
      .mockResolvedValueOnce({ metadataAvailable: true, ports: [listener] })
      .mockImplementationOnce(async () => {
        store.setWorktreeMeta(target, { instanceId: 'replacement' })
        return { metadataAvailable: true, ports: [listener] }
      })
    expect((await killWorkspacePort(store, request)).ok).toBe(false)
  })

  it('refuses Stop when the store no longer routes the workspace locally', async () => {
    const { store, target, request, listener } = localListener()
    vi.spyOn(platformScanner, 'scanPlatformListeningPorts').mockImplementation(async () => {
      store.removeWorktreeMeta(target)
      return { metadataAvailable: true, ports: [listener] }
    })
    expect((await killWorkspacePort(store, request)).ok).toBe(false)
  })

  it('never authorizes a local listener from a paired repo or a paired metadata row', async () => {
    const store = createStore()
    store.addRepo(makeRepo({ id: 'paired', path: workDir, executionHostId: 'runtime:pc' }))
    store.addRepo(makeRepo({ id: 'local', path: join(workDir, 'local') }))
    store.setWorktreeMeta(hostWorktreeTarget({ id: `paired::${workDir}`, hostId: 'local' }), {})
    store.setWorktreeMeta(hostWorktreeTarget({ id: `local::${workDir}`, hostId: 'runtime:pc' }), {})
    expect(getStoreWorkspacePortProbes(store)).toEqual([])
  })

  it('withholds Stop until a scan observes a newly added checkout', async () => {
    const store = createStore()
    const probeCache = getCachedStoreWorkspacePortProbes(store)
    const watcher = new AdvertisedUrlWatcher()
    vi.spyOn(platformScanner, 'scanPlatformListeningPorts').mockResolvedValue({
      metadataAvailable: true,
      ports: [{ host: '127.0.0.1', port: 5173, pid: 42, cwd: workDir }]
    })
    const scan = scanWorkspacePorts(probeCache.probes, watcher, { probeCache })
    store.addRepo(makeRepo({ id: 'repo', path: workDir }))
    const target = hostWorktreeTarget({ id: `repo::${workDir}`, hostId: 'local' })
    store.setWorktreeMeta(target, { instanceId: 'new' })

    expect((await scan).ports[0]).toMatchObject({ kind: 'workspace', pid: undefined })
    const latest = probeCache.latest()
    const next = await scanWorkspacePorts(latest.probes, watcher, { probeCache: latest })
    expect(next.ports[0]?.pid).toBe(42)
  })

  it('renews a repeated startup banner when only a partial scan validated the old PID', () => {
    const { store, target, listener } = localListener()
    const watcher = new AdvertisedUrlWatcher()
    watcher.bindPty('pty', target.id)
    watcher.ingest('pty', 'https://app.local:5173\n')
    watcher.lookup(target.id, 5173, 42)
    watcher.ingest('pty', 'https://app.local:5173\n')
    const [port, other] = attributePortsToWorkspaces(
      [listener, { ...listener, pid: 84 }],
      getCachedStoreWorkspacePortProbes(store).normalized
    )
    for (const mode of ['stale', 'metadata-skipped'] as const) {
      expect(portAttribution.enrichPort(port, watcher, mode).protocol).toBe('https')
      expect(portAttribution.enrichPort(other, watcher, mode).protocol).toBe('http')
    }
    watcher.reconcileWorkspaces(new Map([[target.id, []]]))
    expect(watcher.lookup(target.id, 5173, 84)?.origin).toBe('https://app.local:5173')
  })

  it('validates a reprinted HTTPS banner on a partial scan after a listener restart', () => {
    const watcher = new AdvertisedUrlWatcher()
    watcher.bindPty('pty', 'app')
    watcher.ingest('pty', 'https://app.local:5173\n')
    watcher.reconcileWorkspaces(new Map([['app', [{ port: 5173, pid: 42 }]]]))
    watcher.lookup('app', 5173, 42)
    watcher.ingest('pty', 'https://app.local:5173\n')
    expect(watcher.lookup('app', 5173)?.validatedListenerPid).toBe(42)
    expect(watcher.lookup('app', 5173, 84)?.origin).toBe('https://app.local:5173')
    watcher.reconcileWorkspaces(new Map([['app', [{ port: 5173, pid: 84 }]]]))
    expect(watcher.lookup('app', 5173, 84)?.protocol).toBe('https')
    expect(watcher.lookup('app', 5173, 85)).toBeUndefined()
  })

  it('reads a fresh banner without pinning it when skipped metadata matches the last listener', async () => {
    const { store, target, listener } = localListener()
    const probes = getStoreWorkspacePortProbes(store)
    const watcher = new AdvertisedUrlWatcher()
    watcher.reconcileWorkspaces(new Map([[target.id, [listener]]]))
    watcher.bindPty('app', target.id)
    watcher.ingest('app', 'https://app.local:5173\n')
    vi.spyOn(platformScanner, 'scanPlatformListeningPorts')
      .mockResolvedValueOnce({ metadataAvailable: false, ports: [{ ...listener, pid: 43 }] })
      .mockResolvedValueOnce({ metadataAvailable: false, ports: [listener] })

    expect((await scanWorkspacePorts(probes, watcher)).ports[0]).not.toHaveProperty('advertisedUrl')
    expect((await scanWorkspacePorts(probes, watcher)).ports[0]).toMatchObject({
      protocol: 'https',
      advertisedUrl: 'https://app.local:5173'
    })
    expect(watcher.lookup(target.id, 5173)?.validatedListenerPid).toBeUndefined()
  })

  it.each(['rename', 'remove'])('validates HTTPS across a concurrent sibling %s', async (edit) => {
    const { store, target, listener } = localListener()
    const other = hostWorktreeTarget({ id: `repo::${join(workDir, 'other')}`, hostId: 'local' })
    store.setWorktreeMeta(other, { displayName: 'Other' })
    const watcher = new AdvertisedUrlWatcher()
    watcher.bindPty('app', target.id)
    watcher.ingest('app', 'ready on https://app.local:5173\n')
    const probeCache = getCachedStoreWorkspacePortProbes(store)
    const delayed = Promise.withResolvers<PlatformListeningPortScan>()
    vi.spyOn(platformScanner, 'scanPlatformListeningPorts').mockReturnValueOnce(delayed.promise)
    const scan = scanWorkspacePorts(probeCache.probes, watcher, { probeCache })
    if (edit === 'remove') {
      store.removeWorktreeMeta(other)
      watcher.forgetWorktree(other.id)
    } else {
      store.setWorktreeMeta(other, { displayName: 'Renamed' })
    }
    delayed.resolve({ metadataAvailable: true, ports: [listener] })
    expect((await scan).ports[0]).toMatchObject({
      protocol: 'https',
      advertisedUrl: 'https://app.local:5173',
      owner: { worktreeId: target.id }
    })
    expect(watcher.lookup(target.id, 5173)?.validatedListenerPid).toBe(42)
  })

  it('keeps HTTPS for a late scan without letting it overwrite a newer listener snapshot', async () => {
    const watcher = new AdvertisedUrlWatcher()
    const app = { id: `repo::${workDir}`, repoId: 'repo', displayName: 'App', path: workDir }
    const otherPath = join(workDir, 'other')
    mkdirSync(otherPath)
    const other = { ...app, repoId: 'other', id: `other::${otherPath}`, path: otherPath }
    const listener = { host: '127.0.0.1', port: 5173, pid: 42, cwd: workDir }
    const sibling = { ...listener, cwd: otherPath, pid: 43, port: 3000 }
    const delayed = Promise.withResolvers<PlatformListeningPortScan>()
    vi.spyOn(platformScanner, 'scanPlatformListeningPorts')
      .mockReturnValueOnce(delayed.promise)
      .mockResolvedValueOnce({ metadataAvailable: true, ports: [listener] })
    watcher.bindPty('app', app.id)
    watcher.ingest('app', 'ready on https://app.local:5173\n')
    watcher.bindPty('other', other.id)
    watcher.ingest('other', 'ready on https://other.local:3000\n')
    const older = scanWorkspacePorts([app, other], watcher)
    await scanWorkspacePorts([app], watcher, { repoId: 'repo' })
    watcher.ingest('app', 'ready on https://app.local:5173\n')
    delayed.resolve({ metadataAvailable: true, ports: [listener, sibling] })
    expect((await older).ports).toMatchObject([
      { protocol: 'https', advertisedUrl: 'https://other.local:3000' },
      { protocol: 'https', advertisedUrl: 'https://app.local:5173' }
    ])
    expect(watcher.lookup(other.id, 3000)?.validatedListenerPid).toBe(43)
  })

  it('keeps newer listener snapshots and validated URLs when an older full scan finishes last', async () => {
    const watcher = new AdvertisedUrlWatcher()
    const app = { id: `repo::${workDir}`, repoId: 'repo', displayName: 'App', path: workDir }
    const otherPath = join(workDir, 'other')
    mkdirSync(otherPath)
    const other = { ...app, id: `repo::${otherPath}`, path: otherPath }
    const listener = { host: '127.0.0.1', port: 5173, pid: 42, cwd: workDir }
    const delayed = Promise.withResolvers<PlatformListeningPortScan>()
    vi.spyOn(platformScanner, 'scanPlatformListeningPorts')
      .mockReturnValueOnce(delayed.promise)
      .mockResolvedValueOnce({
        metadataAvailable: true,
        ports: [listener, { ...listener, port: 3000, pid: 43, cwd: otherPath }]
      })
    const older = scanWorkspacePorts([app], watcher)
    watcher.bindPty('pty', app.id)
    watcher.ingest('pty', 'ready on http://app.local:5173\n')
    await scanWorkspacePorts([app, other], watcher, { repoId: 'repo' })
    delayed.resolve({ metadataAvailable: true, ports: [{ ...listener, pid: 41 }] })
    await older
    expect(watcher.getTrackedWorktreeIds().has(other.id)).toBe(true)
    expect(watcher.lookup(app.id, 5173, 42)?.origin).toBe('http://app.local:5173')
  })

  it('orders scans before runtime catalog discovery can race a newly added workspace', async () => {
    const watcher = new AdvertisedUrlWatcher()
    const app = { id: `repo::${workDir}`, repoId: 'repo', displayName: 'App', path: workDir }
    const catalog = Promise.withResolvers<(typeof app)[]>()
    vi.spyOn(platformScanner, 'scanPlatformListeningPorts').mockResolvedValue({
      metadataAvailable: true,
      ports: [{ host: '127.0.0.1', port: 5173, pid: 42, cwd: workDir }]
    })
    const older = scanWorkspacePorts(() => catalog.promise, watcher)
    await scanWorkspacePorts([app], watcher)
    catalog.resolve([])
    await older
    expect(watcher.getTrackedWorktreeIds()).toEqual(new Set([app.id]))
  })

  it('does not pin a recreated workspace banner to the removed listener', async () => {
    const watcher = new AdvertisedUrlWatcher()
    const id = `repo::${workDir}`
    vi.spyOn(platformScanner, 'scanPlatformListeningPorts').mockResolvedValue({
      metadataAvailable: true,
      ports: [{ host: '127.0.0.1', port: 5173, pid: 42, cwd: workDir }]
    })
    const scan = scanWorkspacePorts(
      [{ id, repoId: 'repo', displayName: 'App', path: workDir }],
      watcher
    )
    watcher.forgetWorktree(id)
    watcher.bindPty('new-pty', id)
    watcher.ingest('new-pty', 'ready on http://new.local:5173\n')
    expect((await scan).ports[0]).not.toHaveProperty('advertisedUrl')
    expect(watcher.lookup(id, 5173, 84)?.origin).toBe('http://new.local:5173')
  })

  it('prunes orphaned local snapshots only after a complete full scan and preserves SSH', async () => {
    const store = createStore()
    const watcher = new AdvertisedUrlWatcher()
    watcher.reconcileWorkspaces(new Map([['gone::/app', [{ port: 5173 }]]]))
    watcher.reconcileScan(['ssh::/other'], [{ port: 3000 }])
    vi.spyOn(platformScanner, 'scanPlatformListeningPorts')
      .mockResolvedValueOnce({ ports: [], metadataAvailable: false })
      .mockResolvedValue({ ports: [], metadataAvailable: true })
    const full = getCachedStoreWorkspacePortProbes(store)
    const scoped = getCachedStoreWorkspacePortProbes(store, 'repo')
    await scanWorkspacePorts([], watcher, { probeCache: full })
    await scanWorkspacePorts([], watcher, { probeCache: scoped })
    expect(watcher.hasLocalScanEvidence()).toBe(true)
    await scanWorkspacePorts([], watcher, { probeCache: full, background: true })
    expect(watcher.getTrackedWorktreeIds()).toEqual(new Set(['ssh::/other']))
    expect((await scanWorkspacePorts([], watcher, { background: true })).skipped).toBe(true)
  })

  it('shares an observation by revision but queues a fresh one even if the first fails', async () => {
    const store = createStore()
    const wt1 = join(workDir, 'wt-live')
    mkdirSync(wt1, { recursive: true })
    store.addRepo(makeRepo({ id: 'repo-1', path: workDir }))
    const target = hostWorktreeTarget({ id: `repo-1::${wt1}`, hostId: 'local' })
    store.setWorktreeMeta(target, { displayName: 'Live' })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: workspacePorts:scan ignores its IpcMainInvokeEvent parameter
    const fakeEvent = {} as IpcMainInvokeEvent
    let scanHandler: ((rawArgs?: unknown) => Promise<unknown>) | undefined
    const fakeIpc: IpcHandleRegistrar = {
      handle: (channel, listener) => {
        if (channel === 'workspacePorts:scan') {
          scanHandler = (rawArgs) => Promise.resolve(listener(fakeEvent, rawArgs))
        }
      }
    }
    registerWorkspacePortIpcHandlers(store, fakeIpc)
    expect(scanHandler).toBeDefined()

    let rejectFirst!: (error: Error) => void
    const firstScanPromise = new Promise<PlatformListeningPortScan>((_resolve, reject) => {
      rejectFirst = reject
    })
    let listening = false
    vi.spyOn(platformScanner, 'scanPlatformListeningPorts')
      .mockImplementationOnce(() => firstScanPromise)
      .mockImplementationOnce(async () => ({
        ports: listening
          ? [{ host: '127.0.0.1', port: 4321, pid: 555, cwd: realpathSync(wt1) }]
          : [],
        metadataAvailable: true
      }))
      .mockResolvedValue({ ports: [], metadataAvailable: true })

    // Two concurrent requests at the same revision share one in-flight scan.
    const pendingA = scanHandler!({})
    const pendingB = scanHandler!({})
    const fresh = scanHandler!({ fresh: true })
    const alsoFresh = scanHandler!({ fresh: true })

    listening = true
    rejectFirst(new Error('Port scan probe worker exited with code 1'))
    const [resA, resB] = await Promise.all([pendingA, pendingB])
    expect(resA).toMatchObject({
      ports: [],
      unavailableReason: expect.stringContaining('Port scanning is unavailable')
    })
    expect(resB).toEqual(resA)

    const recovered = await fresh
    expect(await alsoFresh).toEqual(recovered)
    expect(recovered).toMatchObject({
      ports: [
        {
          port: 4321,
          kind: 'workspace',
          owner: { worktreeId: target.id }
        }
      ]
    })
    expect(await scanHandler!({})).toMatchObject({ ports: [] })
  })
})
