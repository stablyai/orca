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

const [PARENT, ENV] = ['windows', 'relayed-wsl:windows:wsl%3AUbuntu']
const route: WorktreeOperationRoute = { executionHostId: null, runtimeEnvironmentId: ENV }
const err = () => new Error('moved')
const guard = (r = route) =>
  captureWorktreeOperationGenerationGuard(
    () => ({}),
    'wt',
    r,
    err,
    () => r
  )
const assertSnap = (snap: WorktreeOperationGenerationSnapshot, r = route) =>
  assertWorktreeOperationGenerationSnapshotCurrent(
    () => ({}),
    'wt',
    snap,
    err,
    () => r
  )
const expectHeldRefused = (snap: WorktreeOperationGenerationSnapshot, rt: string, r = route) =>
  expect(() => assertSnap(holdWorktreeOperationGenerationSnapshot(snap, rt), r)).toThrow('moved')
const connectionMovesTo = (runtimeId: string, env = ENV): void => {
  advanceRuntimeEnvironmentConnectionGeneration(env)
  recordRuntimeEnvironmentRuntimeId(env, runtimeId)
}

beforeEach(() => {
  clearRuntimeEnvironmentConnectionGenerations()
  replaceRuntimeEnvironmentRevisions([{ id: PARENT, createdAt: 1, pairingRevision: 1 }])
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
  const same = { retired: [], sameHost: [{ id: PARENT, fromRevision: 1, toRevision: 2 }] }
  replaceRuntimeEnvironmentRevisions([{ id: PARENT, createdAt: 1, pairingRevision: 2 }], same)
  expect(assertSnap(holdWorktreeOperationGenerationSnapshot(snap, 'runtime-1'))).toEqual(route)
})
it('fails closed for re-paired, replaced, pending, removed, undefined-pairing, and SSH generation bumps', () => {
  type C = Parameters<typeof replaceRuntimeEnvironmentRevisions>[1]
  const rev = (r: number, c: C = { retired: [], sameHost: [] }, createdAt = r) =>
    replaceRuntimeEnvironmentRevisions([{ id: PARENT, createdAt, pairingRevision: r }], c)
  const cases = [
    () => rev(2, { retired: [PARENT], sameHost: [] }),
    () => rev(1, { retired: [], sameHost: [] }, 2),
    () => rev(2, { retired: [], sameHost: [], pending: [{ id: PARENT, fromRevision: 1 }] }),
    () => replaceRuntimeEnvironmentRevisions([])
  ]
  for (const mutate of cases) {
    rev(1)
    const fence = guard()
    mutate()
    connectionMovesTo('runtime-1')
    expect(() => fence.assertCurrent('runtime-1')).toThrow('moved')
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
  const states = ['connected', 'disconnected'] as const
  states.forEach((s) => st.setEnvironmentSshConnectionState(ENV, 'box', ssh(s)))
  expectHeldRefused(ntSnap, 'runtime-2', nested)
  const dSnap = captureWorktreeOperationGenerationSnapshot(direct)
  states.forEach((s) => st.setSshConnectionState('box', ssh(s)))
  expect(holdWorktreeOperationGenerationSnapshot(dSnap, 'runtime-2')).toBe(dSnap)
  expect(() => assertSnap(dSnap, direct)).toThrow('moved')
})
it('handles unregistered hosts strictly and holds shared bot hosts while active', async () => {
  replaceRuntimeEnvironmentRevisions([])
  const unreg = guard()
  connectionMovesTo('runtime-1')
  expect(captureWorktreeOperationMachineContinuity(ENV)?.isProven()).toBe(false)
  expect(() => unreg.assertCurrent('runtime-1')).toThrow('moved')
  const h = {
    environmentId: 'shared-bot:env',
    shareId: 's',
    botId: 'b',
    botName: 'S',
    ownerName: 'O'
  }
  const s = { sharing: true, hosts: [{ ...h, link: { kind: 'connected' as const } }], requests: [] }
  const onChanged = (cb: (x: typeof s) => void) => (cb(s), () => {})
  vi.stubGlobal('window', { api: { sharedBotHosts: { onChanged, list: async () => s } } })
  const stop = installSharedBotHostCatalog()
  try {
    await sharedBotHostsAnswered()
    const sr = { executionHostId: null, runtimeEnvironmentId: h.environmentId }
    const fence = guard(sr)
    connectionMovesTo('r-s', h.environmentId)
    expect(fence.assertCurrent('r-s')).toEqual(sr)
  } finally {
    stop()
  }
})
