import { expect, it, vi } from 'vitest'
import { DaemonPtyAdapter } from '../daemon/providers/adapter/daemon-pty-adapter'
import { DaemonPtyRouter } from '../daemon/providers/routing/daemon-pty-router'
import {
  clearDaemonProvider,
  replaceDaemonProvider
} from '../daemon/providers/lifecycle/daemon-provider-access'
import { getLocalPtyProvider, setLocalPtyProvider } from '../ipc/pty/provider/registry'
import type { Store } from '../persistence/loading-store/store'
import type { SessionInfo } from '../daemon/protocol/daemon-session-info'
import { hydrateLocalPtyRegistryAtBoot } from './hydrate-local-pty-registry'
import { WindowOwnershipService } from '../runtime/window-ownership/window-ownership'
import { workspaceIdentityOf } from '../../shared/window-ownership/window-claims'
import { getRegisteredPtyPid, registeredPty, registerPty, unregisterPty } from './pty-registry'
import { collectSessionInfos } from './local-pty-boot-inventory'

it('keeps live rows but withholds absence proof when one daemon never answers', async () => {
  const current = new DaemonPtyAdapter({ socketPath: 'current', tokenPath: 'unused' })
  const legacy = new DaemonPtyAdapter({
    socketPath: 'legacy',
    tokenPath: 'unused',
    protocolVersion: 1
  })
  const provider = new DaemonPtyRouter({ current, legacy: [legacy] })
  const id = 'folder:project@@session'
  current.listSessions = async () => [
    {
      sessionId: id,
      pid: 20,
      isAlive: true,
      state: 'running',
      shellState: 'ready',
      cwd: null,
      cols: 80,
      rows: 24,
      createdAt: 1
    }
  ]
  legacy.listSessions = () => new Promise(() => {})
  vi.useFakeTimers()
  try {
    const rows: string[] = []
    const first = Promise.withResolvers<void>()
    const listing = collectSessionInfos(provider, new AbortController().signal, (sessions) => {
      rows.push(...sessions.map((s) => s.sessionId))
      first.resolve()
    })
    await first.promise
    expect(rows).toEqual(['folder:project@@session'])
    await vi.runAllTimersAsync()
    expect(await listing).toMatchObject({ complete: false, sessions: [{ sessionId: id }] })
  } finally {
    vi.useRealTimers()
    provider.dispose()
  }
})

it('withholds incomplete PIDs and reconciles only boot rows on retry', async () => {
  const previous = getLocalPtyProvider()
  const current = new DaemonPtyAdapter({ socketPath: 'current', tokenPath: 'unused' })
  const legacy = new DaemonPtyAdapter({
    socketPath: 'legacy',
    tokenPath: 'unused',
    protocolVersion: 1
  })
  const provider = new DaemonPtyRouter({ current, legacy: [legacy] })
  const worktreeId = 'folder:project'
  const owners = new WindowOwnershipService()
  const exited = 'folder:project@@exited'
  const duplicate = 'folder:project@@duplicate'
  const live = 'folder:project@@live'
  const recovered = 'folder:project@@recovered'
  const rows = (pid: number, incarnationId: string): SessionInfo[] =>
    [duplicate, live, recovered, exited].map((sessionId) => ({
      sessionId,
      pid,
      incarnationId,
      isAlive: true,
      state: 'running',
      shellState: 'ready',
      cwd: null,
      cols: 80,
      rows: 24,
      createdAt: 1
    }))
  const pending = Promise.withResolvers<SessionInfo[]>()
  legacy.listSessions = async () => rows(31, 'legacy')
  current.listSessions = () => pending.promise
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only local folder verification reads the store.
  const store = {
    getAllWorktreeMeta: () => ({}),
    getRepos: () => [],
    getFolderWorkspaces: () => [{ id: 'project', executionHostId: 'local' }],
    getProjectGroups: () => []
  } as unknown as Store
  replaceDaemonProvider(provider)
  vi.useFakeTimers()
  try {
    const bind = (id: string, workspace: string) =>
      owners.bindPty(id, workspaceIdentityOf('local', workspace))
    const hydration = hydrateLocalPtyRegistryAtBoot(store, bind)
    await vi.advanceTimersByTimeAsync(0)
    expect(registeredPty(recovered)?.pid).toBeNull()
    expect(owners.hasPtyBinding(recovered)).toBe(false)
    registerPty({ ptyId: live, worktreeId, pid: 99, sessionId: live, paneKey: 'live' })
    expect(getRegisteredPtyPid(recovered)).toBeNull()
    await vi.runAllTimersAsync()
    await hydration
    expect(getRegisteredPtyPid(recovered)).toBeNull()
    const delayed = Promise.withResolvers<SessionInfo[]>()
    legacy.listSessions = () => delayed.promise
    pending.resolve(rows(30, 'current'))
    const retry = hydrateLocalPtyRegistryAtBoot(store, bind)
    await vi.advanceTimersByTimeAsync(0)
    expect(registeredPty(exited)?.pid).toBeNull()
    unregisterPty(exited)
    delayed.resolve(rows(31, 'legacy').filter((info) => info.sessionId === duplicate))
    await retry
    expect(registeredPty(exited)).toBeUndefined()
    expect(owners.hasPtyBinding(exited)).toBe(false)
    expect(owners.hasPtyBinding(duplicate)).toBe(false)
    expect(owners.hasPtyBinding(recovered)).toBe(true)
    expect(getRegisteredPtyPid(recovered)).toBe(30)
    expect(getRegisteredPtyPid(duplicate)).toBeNull()
    expect(getRegisteredPtyPid(live)).toBe(99)
  } finally {
    vi.useRealTimers()
    clearDaemonProvider()
    setLocalPtyProvider(previous)
    unregisterPty(exited)
    unregisterPty(duplicate)
    unregisterPty(live)
    unregisterPty(recovered)
    provider.dispose()
  }
})
