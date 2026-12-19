// The runtime a connection's status names, kept beside its counter: an import's guard reads it to
// tell its own woken runtime from another, so a new connection or a cleared status must unset it.
import { beforeEach, expect, it } from 'vitest'
import {
  advanceRuntimeEnvironmentConnectionGeneration,
  clearRuntimeEnvironmentConnectionGenerations,
  getRecordedRuntimeEnvironmentRuntimeId,
  recordRuntimeEnvironmentRuntimeId
} from './runtime-status-connection-generation'

beforeEach(() => {
  clearRuntimeEnvironmentConnectionGenerations()
  recordRuntimeEnvironmentRuntimeId('host', 'runtime-1')
})

it('forgets the runtime when a status names none', () => {
  recordRuntimeEnvironmentRuntimeId('host', undefined)
  expect(getRecordedRuntimeEnvironmentRuntimeId('host')).toBeUndefined()
})

it('forgets the runtime when the connection advances', () => {
  advanceRuntimeEnvironmentConnectionGeneration('host')
  expect(getRecordedRuntimeEnvironmentRuntimeId('host')).toBeUndefined()
})
