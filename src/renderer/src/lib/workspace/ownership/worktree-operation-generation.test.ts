// A worktree operation's fence holds to a moved connection only when the operation names the
// runtime its own call proved and the connection now records that runtime. Every caller that names
// none (a removal, any explorer operation but an import) keeps the strict check.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  advanceRuntimeEnvironmentConnectionGeneration,
  clearRuntimeEnvironmentConnectionGenerations,
  recordRuntimeEnvironmentRuntimeId
} from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { useAppStore } from '@/store/index'
import {
  assertWorktreeOperationGenerationSnapshotCurrent,
  captureWorktreeOperationGenerationGuard,
  captureWorktreeOperationGenerationSnapshot,
  captureWorktreeOperationMachineContinuity,
  holdWorktreeOperationGenerationSnapshot,
  type WorktreeOperationGenerationSnapshot
} from './worktree-operation-generation'
import type { WorktreeOperationRoute } from './worktree-operation-route'
import {
  installSharedBotHostCatalog,
  sharedBotHostsAnswered
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'

const ENV = 'relayed-wsl:windows:wsl%3AUbuntu'
const route: WorktreeOperationRoute = { executionHostId: null, runtimeEnvironmentId: ENV }
const guard = (r: WorktreeOperationRoute = route) =>
  captureWorktreeOperationGenerationGuard(
    () => ({}),
    'wt',
    r,
    () => new Error('moved'),
    () => r
  )
const assertSnap = (snap: WorktreeOperationGenerationSnapshot, r: WorktreeOperationRoute = route) =>
  assertWorktreeOperationGenerationSnapshotCurrent(
    () => ({}),
    'wt',
    snap,
    () => new Error('moved'),
    () => r
  )
const expectHeldRefused = (
  snap: WorktreeOperationGenerationSnapshot,
  rt: string,
  r: WorktreeOperationRoute = route
) => expect(() => assertSnap(holdWorktreeOperationGenerationSnapshot(snap, rt), r)).toThrow('moved')
const connectionMovesTo = (runtimeId: string, env = ENV): void => {
  advanceRuntimeEnvironmentConnectionGeneration(env)
  recordRuntimeEnvironmentRuntimeId(env, runtimeId)
}

beforeEach(() => {
  clearRuntimeEnvironmentConnectionGenerations()
  replaceRuntimeEnvironmentRevisions([{ id: ENV, createdAt: 1, pairingRevision: 1 }])
})

afterEach(() => {
  vi.unstubAllGlobals()
  replaceRuntimeEnvironmentRevisions([])
  clearRuntimeEnvironmentConnectionGenerations()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('holds to a connection that moved to the runtime the operation proved', () => {
  const fence = guard()
  connectionMovesTo('runtime-1')
  expect(fence.assertCurrent('runtime-1')).toEqual(route)
  expect(fence.assertCurrent('runtime-1')).toEqual(route)
})

it('stays strict for a caller that names no runtime', () => {
  const fence = guard()
  connectionMovesTo('runtime-1')
  expect(() => fence.assertCurrent()).toThrow('moved')
  const unrecorded = guard()
  advanceRuntimeEnvironmentConnectionGeneration(ENV)
  expect(() => unrecorded.assertCurrent()).toThrow('moved')
})

it('ends the operation when the connection moved to another runtime, or none', () => {
  const other = guard()
  connectionMovesTo('runtime-2')
  expect(() => other.assertCurrent('runtime-1')).toThrow('moved')
  const none = guard()
  advanceRuntimeEnvironmentConnectionGeneration(ENV)
  expect(() => none.assertCurrent('runtime-1')).toThrow('moved')
})

it('holds non-SSH snapshot across proven wake, stale runtimeSshGeneration, and same-host pairing rotation', () => {
  const snap = captureWorktreeOperationGenerationSnapshot(route)
  connectionMovesTo('runtime-1')
  useAppStore.getState().markEnvironmentSshStateStale(ENV)
  const same = { retired: [], sameHost: [{ id: ENV, fromRevision: 1, toRevision: 2 }] }
  replaceRuntimeEnvironmentRevisions([{ id: ENV, createdAt: 1, pairingRevision: 2 }], same)
  expect(assertSnap(holdWorktreeOperationGenerationSnapshot(snap, 'runtime-1'))).toEqual(route)
})
it('fails closed for re-paired, pending, removed, undefined-pairing, and SSH generation bumps', () => {
  type C = Parameters<typeof replaceRuntimeEnvironmentRevisions>[1]
  const rev = (r: number, c: C = { retired: [], sameHost: [] }) =>
    replaceRuntimeEnvironmentRevisions([{ id: ENV, createdAt: r, pairingRevision: r }], c)
  const cases = [
    () => rev(2, { retired: [ENV], sameHost: [] }),
    () => rev(2, { retired: [], sameHost: [], pending: [{ id: ENV, fromRevision: 1 }] }),
    () => replaceRuntimeEnvironmentRevisions([])
  ]
  for (const mutate of cases) {
    rev(1)
    const snap = captureWorktreeOperationGenerationSnapshot(route)
    mutate()
    connectionMovesTo('runtime-1')
    expectHeldRefused(snap, 'runtime-1')
  }
  const uSnap = captureWorktreeOperationGenerationSnapshot(route)
  rev(5)
  connectionMovesTo('runtime-1')
  const uHeld = holdWorktreeOperationGenerationSnapshot(uSnap, 'runtime-1')
  expect(uSnap.runtimePairingRevision ?? uHeld.runtimePairingRevision).toBeUndefined()
  expectHeldRefused(uSnap, 'runtime-1')
  const nested = { executionHostId: 'ssh:box' as const, runtimeEnvironmentId: ENV }
  const direct = { executionHostId: 'ssh:box' as const, runtimeEnvironmentId: null }
  const st = useAppStore.getState()
  const nSnap = captureWorktreeOperationGenerationSnapshot(nested)
  connectionMovesTo('runtime-1')
  st.markEnvironmentSshStateStale(ENV)
  expectHeldRefused(nSnap, 'runtime-1', nested)
  const ssh = (status: 'connected' | 'disconnected') =>
    ({ targetId: 'box', status, error: null, reconnectAttempt: 0 }) as const
  const ntSnap = captureWorktreeOperationGenerationSnapshot(nested)
  connectionMovesTo('runtime-2')
  st.setEnvironmentSshConnectionState(ENV, 'box', ssh('connected'))
  st.setEnvironmentSshConnectionState(ENV, 'box', ssh('disconnected'))
  expectHeldRefused(ntSnap, 'runtime-2', nested)
  const dSnap = captureWorktreeOperationGenerationSnapshot(direct)
  st.setSshConnectionState('box', ssh('connected'))
  st.setSshConnectionState('box', ssh('disconnected'))
  expect(holdWorktreeOperationGenerationSnapshot(dSnap, 'runtime-2')).toBe(dSnap)
  expect(() => assertSnap(dSnap, direct)).toThrow('moved')
})
it('handles unregistered hosts strictly and holds shared bot hosts while active', async () => {
  replaceRuntimeEnvironmentRevisions([])
  expect(captureWorktreeOperationMachineContinuity(ENV)?.isProven()).toBe(false)
  const [sharedEnv, link] = ['shared-bot:env', { kind: 'connected' as const }]
  const h = { environmentId: sharedEnv, shareId: 's', botId: 'b', botName: 'S', ownerName: 'O' }
  const s = { sharing: true, hosts: [{ ...h, link }], requests: [] }
  const onChanged = (cb: (x: typeof s) => void) => (cb(s), () => {})
  vi.stubGlobal('window', { api: { sharedBotHosts: { onChanged, list: async () => s } } })
  const stop = installSharedBotHostCatalog()
  try {
    await sharedBotHostsAnswered()
    const sr = { executionHostId: null, runtimeEnvironmentId: sharedEnv }
    const fence = guard(sr)
    connectionMovesTo('r-s', sharedEnv)
    expect(fence.assertCurrent('r-s')).toEqual(sr)
  } finally {
    stop()
  }
})
