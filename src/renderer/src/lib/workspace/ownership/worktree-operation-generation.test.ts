// A worktree operation's fence holds to a moved connection only when the operation names the
// runtime its own call proved and the connection now records that runtime. Every caller that names
// none (a removal, any explorer operation but an import) keeps the strict check.
import { afterEach, beforeEach, expect, it } from 'vitest'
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
  holdWorktreeOperationGenerationSnapshot
} from './worktree-operation-generation'

const ENV = 'relayed-wsl:windows:wsl%3AUbuntu'
const route = { executionHostId: null, runtimeEnvironmentId: ENV }
const guard = () =>
  captureWorktreeOperationGenerationGuard(
    () => ({}),
    'wt',
    route,
    () => new Error('moved'),
    () => route
  )
// The woken host answers: a new connection, recording its runtime.
const connectionMovesTo = (runtimeId: string): void => {
  advanceRuntimeEnvironmentConnectionGeneration(ENV)
  recordRuntimeEnvironmentRuntimeId(ENV, runtimeId)
}

beforeEach(() => {
  clearRuntimeEnvironmentConnectionGenerations()
  replaceRuntimeEnvironmentRevisions([{ id: ENV, createdAt: 1, pairingRevision: 1 }])
})

afterEach(() => {
  replaceRuntimeEnvironmentRevisions([])
  clearRuntimeEnvironmentConnectionGenerations()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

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
  const snap = captureWorktreeOperationGenerationSnapshot(route)
  connectionMovesTo('runtime-1')
  useAppStore.getState().markEnvironmentSshStateStale(ENV)
  replaceRuntimeEnvironmentRevisions([{ id: ENV, createdAt: 1, pairingRevision: 2 }], {
    retired: [],
    sameHost: [{ id: ENV, fromRevision: 1, toRevision: 2 }]
  })
  const held = holdWorktreeOperationGenerationSnapshot(snap, 'runtime-1')
  expect(
    assertWorktreeOperationGenerationSnapshotCurrent(
      () => ({}),
      'wt',
      held,
      () => new Error('moved'),
      () => route
    )
  ).toEqual(route)
})

it('fails closed for re-paired, pending, removed, or undefined-pairing environments', () => {
  // Different-machine re-pair (retired)
  const snap = captureWorktreeOperationGenerationSnapshot(route)
  replaceRuntimeEnvironmentRevisions([{ id: ENV, createdAt: 2, pairingRevision: 2 }], {
    retired: [ENV],
    sameHost: []
  })
  connectionMovesTo('runtime-1')
  expect(() =>
    assertWorktreeOperationGenerationSnapshotCurrent(
      () => ({}),
      'wt',
      holdWorktreeOperationGenerationSnapshot(snap, 'runtime-1'),
      () => new Error('moved'),
      () => route
    )
  ).toThrow('moved')

  // Pending continuation (unproven identity)
  replaceRuntimeEnvironmentRevisions([{ id: ENV, createdAt: 1, pairingRevision: 1 }])
  const pendingSnap = captureWorktreeOperationGenerationSnapshot(route)
  replaceRuntimeEnvironmentRevisions([{ id: ENV, createdAt: 1, pairingRevision: 2 }], {
    retired: [],
    sameHost: [],
    pending: [{ id: ENV, fromRevision: 1 }]
  })
  connectionMovesTo('runtime-1')
  expect(() =>
    assertWorktreeOperationGenerationSnapshotCurrent(
      () => ({}),
      'wt',
      holdWorktreeOperationGenerationSnapshot(pendingSnap, 'runtime-1'),
      () => new Error('moved'),
      () => route
    )
  ).toThrow('moved')

  // Removed environment
  replaceRuntimeEnvironmentRevisions([{ id: ENV, createdAt: 1, pairingRevision: 1 }])
  const removedSnap = captureWorktreeOperationGenerationSnapshot(route)
  replaceRuntimeEnvironmentRevisions([])
  connectionMovesTo('runtime-1')
  expect(() =>
    assertWorktreeOperationGenerationSnapshotCurrent(
      () => ({}),
      'wt',
      holdWorktreeOperationGenerationSnapshot(removedSnap, 'runtime-1'),
      () => new Error('moved'),
      () => route
    )
  ).toThrow('moved')

  // Undefined initial pairing revision is never upgraded
  replaceRuntimeEnvironmentRevisions([])
  const undefSnap = captureWorktreeOperationGenerationSnapshot(route)
  expect(undefSnap.runtimePairingRevision).toBeUndefined()
  replaceRuntimeEnvironmentRevisions([{ id: ENV, createdAt: 1, pairingRevision: 5 }])
  connectionMovesTo('runtime-1')
  const heldUndef = holdWorktreeOperationGenerationSnapshot(undefSnap, 'runtime-1')
  expect(heldUndef.runtimePairingRevision).toBeUndefined()
  expect(() =>
    assertWorktreeOperationGenerationSnapshotCurrent(
      () => ({}),
      'wt',
      heldUndef,
      () => new Error('moved'),
      () => route
    )
  ).toThrow('moved')
})

it('never relaxes nested SSH runtimeSshGeneration, nestedSshGeneration, or directSshGeneration', () => {
  const nestedRoute = { executionHostId: 'ssh:box' as const, runtimeEnvironmentId: ENV }
  const nestedSnap = captureWorktreeOperationGenerationSnapshot(nestedRoute)
  connectionMovesTo('runtime-1')
  useAppStore.getState().markEnvironmentSshStateStale(ENV)
  const heldNested = holdWorktreeOperationGenerationSnapshot(nestedSnap, 'runtime-1')
  expect(heldNested.runtimeSshGeneration).toBe(nestedSnap.runtimeSshGeneration)
  expect(() =>
    assertWorktreeOperationGenerationSnapshotCurrent(
      () => ({}),
      'wt',
      heldNested,
      () => new Error('moved'),
      () => nestedRoute
    )
  ).toThrow('moved')

  const sshState = (status: 'connected' | 'disconnected') => ({
    targetId: 'box',
    status,
    error: null,
    reconnectAttempt: 0
  })

  // Nested SSH target connection generation bump
  const nestedTargetSnap = captureWorktreeOperationGenerationSnapshot(nestedRoute)
  connectionMovesTo('runtime-2')
  useAppStore.getState().setEnvironmentSshConnectionState(ENV, 'box', sshState('connected'))
  useAppStore.getState().setEnvironmentSshConnectionState(ENV, 'box', sshState('disconnected'))
  const heldNestedTarget = holdWorktreeOperationGenerationSnapshot(nestedTargetSnap, 'runtime-2')
  expect(heldNestedTarget.nestedSshGeneration).toBe(nestedTargetSnap.nestedSshGeneration)
  expect(() =>
    assertWorktreeOperationGenerationSnapshotCurrent(
      () => ({}),
      'wt',
      heldNestedTarget,
      () => new Error('moved'),
      () => nestedRoute
    )
  ).toThrow('moved')

  // Direct SSH connection generation bump
  const directRoute = { executionHostId: 'ssh:box' as const, runtimeEnvironmentId: null }
  const directSnap = captureWorktreeOperationGenerationSnapshot(directRoute)
  useAppStore.getState().setSshConnectionState('box', sshState('connected'))
  useAppStore.getState().setSshConnectionState('box', sshState('disconnected'))
  expect(holdWorktreeOperationGenerationSnapshot(directSnap, 'runtime-2')).toBe(directSnap)
  expect(() =>
    assertWorktreeOperationGenerationSnapshotCurrent(
      () => ({}),
      'wt',
      directSnap,
      () => new Error('moved'),
      () => directRoute
    )
  ).toThrow('moved')
})
