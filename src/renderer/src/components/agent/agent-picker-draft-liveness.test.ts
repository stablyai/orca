import { expect, it } from 'vitest'
import { createTestStore, seedStore } from '@/store/testing/app-store-test-fixture'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { agentPickerDraftTargetAlive } from './agent-picker-draft-liveness'

it('retires a kept setup on a removed machine or a WSL host it relayed, and keeps the rest', () => {
  const store = createTestStore()
  seedStore(store, { removedRuntimeEnvironmentIds: new Set(['desk-pc']) })
  const alive = agentPickerDraftTargetAlive(store.getState())
  const on = (executionHostId: string) => alive({ key: executionHostId, executionHostId })

  expect(on(toRuntimeExecutionHostId('desk-pc'))).toBe(false)
  expect(on(toRuntimeExecutionHostId('relayed-wsl:desk-pc:wsl%3AUbuntu'))).toBe(false)
  expect(on(toRuntimeExecutionHostId('relayed-wsl:laptop:wsl%3AUbuntu'))).toBe(true)
  expect(on(toRuntimeExecutionHostId('laptop'))).toBe(true)
  expect(on('local')).toBe(true)
})
