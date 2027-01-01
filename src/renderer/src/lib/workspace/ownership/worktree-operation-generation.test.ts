// A worktree operation's fence holds to a moved connection only when the operation names the
// runtime its own call proved and the connection now records that runtime. Every caller that names
// none (a removal, any explorer operation but an import) keeps the strict check.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  advanceRuntimeEnvironmentConnectionGeneration,
  clearRuntimeEnvironmentConnectionGenerations,
  recordRuntimeEnvironmentRuntimeId
} from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { replaceRuntimeEnvironmentRevisions as setRevs } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { useAppStore } from '@/store/index'
import * as gen from './worktree-operation-generation'
import type { WorktreeOperationRoute } from './worktree-operation-route'
import * as sharedHosts from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'

const [PARENT, ENV] = ['windows', 'relayed-wsl:windows:wsl%3AUbuntu']
const route: WorktreeOperationRoute = { executionHostId: null, runtimeEnvironmentId: ENV }
type Snap = gen.WorktreeOperationGenerationSnapshot
const [st0, err] = [() => ({}), () => new Error('moved')]
const capS = gen.captureWorktreeOperationGenerationSnapshot
const hold = gen.holdWorktreeOperationGenerationSnapshot
const guard = (r = route) => gen.captureWorktreeOperationGenerationGuard(st0, 'wt', r, err, () => r)
const assertSnap = (snap: Snap, r = route) =>
  gen.assertWorktreeOperationGenerationSnapshotCurrent(st0, 'wt', snap, err, () => r)
const expectHeldRefused = (snap: Snap, rt: string, r = route) =>
  expect(() => assertSnap(hold(snap, rt), r)).toThrow('moved')
// The woken host answers: a new connection, recording its runtime.
const connectionMovesTo = (runtimeId: string, env = ENV): void => {
  advanceRuntimeEnvironmentConnectionGeneration(env)
  recordRuntimeEnvironmentRuntimeId(env, runtimeId)
}
const clearG = clearRuntimeEnvironmentConnectionGenerations
const resetSt = () => useAppStore.setState(useAppStore.getInitialState(), true)

beforeEach(() => {
  clearRuntimeEnvironmentConnectionGenerations()
  setRevs([{ id: PARENT, createdAt: 1, pairingRevision: 1 }])
})
afterEach(() => (vi.unstubAllGlobals(), setRevs([]), clearG(), resetSt()))

it('holds to a connection that moved to the runtime the operation proved', () => {
  const fence = guard()
  connectionMovesTo('runtime-1')
  expect(fence.assertCurrent('runtime-1')).toEqual(route)
  // Held from then on, as every later check of the same operation names the same runtime.
  expect(fence.assertCurrent('runtime-1')).toEqual(route)
})

it('stays strict for a caller that names no runtime', () => {
  const fence = guard()
  connectionMovesTo('runtime-1')
  expect(() => fence.assertCurrent()).toThrow('moved')
  // Nor does naming none match a connection that records none.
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
  const [fence, snap] = [guard(), capS(route)]
  connectionMovesTo('runtime-1')
  useAppStore.getState().markEnvironmentSshStateStale(ENV)
  const same = { retired: [], sameHost: [{ id: PARENT, fromRevision: 1, toRevision: 2 }] }
  setRevs([{ id: PARENT, createdAt: 1, pairingRevision: 2 }], same)
  expect([fence.assertCurrent('runtime-1'), assertSnap(hold(snap, 'runtime-1'))]).toEqual([
    route,
    route
  ])
})
it('fails closed for re-paired, replaced, pending, removed, undefined-pairing, and SSH generation bumps', () => {
  type C = Parameters<typeof setRevs>[1]
  const rev = (r: number, c: C = { retired: [], sameHost: [] }, createdAt = r) =>
    setRevs([{ id: PARENT, createdAt, pairingRevision: r }], c)
  const cases = [
    () => rev(2, { retired: [PARENT], sameHost: [] }),
    () => rev(1, { retired: [], sameHost: [] }, 2),
    () => rev(2, { retired: [], sameHost: [], pending: [{ id: PARENT, fromRevision: 1 }] }),
    () => setRevs([])
  ]
  for (const mutate of cases) {
    rev(1)
    const fence = guard()
    mutate()
    expect(() => fence.assertCurrent('runtime-1')).toThrow('moved')
    expect(() => fence.assertCurrent()).toThrow('moved')
    connectionMovesTo('runtime-1')
    expect(() => fence.assertCurrent('runtime-1')).toThrow('moved')
  }
  const pRoute = { executionHostId: null, runtimeEnvironmentId: PARENT }
  const uSnap = capS(pRoute)
  rev(5)
  connectionMovesTo('runtime-1', PARENT)
  const uHeld = hold(uSnap, 'runtime-1')
  expect(uSnap.runtimePairingRevision ?? uHeld.runtimePairingRevision).toBeUndefined()
  expectHeldRefused(uSnap, 'runtime-1', pRoute)
  const nested = { executionHostId: 'ssh:box' as const, runtimeEnvironmentId: ENV }
  const direct = { executionHostId: 'ssh:box' as const, runtimeEnvironmentId: null }
  const st = useAppStore.getState()
  const nSnap = capS(nested)
  connectionMovesTo('runtime-1')
  st.markEnvironmentSshStateStale(ENV)
  expectHeldRefused(nSnap, 'runtime-1', nested)
  const ssh = (status: 'connected' | 'disconnected') =>
    ({ targetId: 'box', status, error: null, reconnectAttempt: 0 }) as const
  const [ntSnap, states] = [capS(nested), ['connected', 'disconnected'] as const]
  connectionMovesTo('runtime-2')
  states.forEach((s) => st.setEnvironmentSshConnectionState(ENV, 'box', ssh(s)))
  expectHeldRefused(ntSnap, 'runtime-2', nested)
  const dSnap = capS(direct)
  states.forEach((s) => st.setSshConnectionState('box', ssh(s)))
  expect(hold(dSnap, 'runtime-2')).toBe(dSnap)
  expect(() => assertSnap(dSnap, direct)).toThrow('moved')
})
it('handles unregistered hosts strictly and holds shared bot hosts while active', async () => {
  setRevs([])
  const unreg = guard()
  connectionMovesTo('runtime-1')
  expect(gen.captureWorktreeOperationMachineContinuity(ENV)?.isProven()).toBe(false)
  expect(() => unreg.assertCurrent('runtime-1')).toThrow('moved')
  const h1 = { environmentId: 'shared-bot:env', shareId: 's', botId: 'b', botName: 'S' }
  const h = { ...h1, ownerName: 'O', link: { kind: 'connected' as const } }
  const s = { sharing: true, hosts: [h], requests: [] }
  const onChanged = (cb: (x: typeof s) => void) => (cb(s), () => {})
  vi.stubGlobal('window', { api: { sharedBotHosts: { onChanged, list: async () => s } } })
  const stop = sharedHosts.installSharedBotHostCatalog()
  try {
    await sharedHosts.sharedBotHostsAnswered()
    const sr = { executionHostId: null, runtimeEnvironmentId: h.environmentId }
    const sharedGuard = guard(sr)
    connectionMovesTo('r-s', h.environmentId)
    expect(sharedGuard.assertCurrent('r-s')).toEqual(sr)
  } finally {
    stop()
  }
})
