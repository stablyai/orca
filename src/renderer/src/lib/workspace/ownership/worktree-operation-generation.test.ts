// A worktree operation's fence holds to a moved connection only when the operation names the
// runtime its own call proved and the connection now records that runtime. Every caller that names
// none (a removal, any explorer operation but an import) keeps the strict check.
import { beforeEach, expect, it } from 'vitest'
import {
  advanceRuntimeEnvironmentConnectionGeneration,
  clearRuntimeEnvironmentConnectionGenerations,
  recordRuntimeEnvironmentRuntimeId
} from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { captureWorktreeOperationGenerationGuard } from './worktree-operation-generation'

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
