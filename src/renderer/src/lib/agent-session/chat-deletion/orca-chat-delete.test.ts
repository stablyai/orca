// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { useDeleteOrcaChat } from './orca-chat-delete'

const calls = vi.hoisted((): unknown[] => [])
vi.mock('@/components/dismiss/confirmation/confirmation-dialog-context', () => ({
  useConfirmationDialog: () => async () => true
}))
vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: async () => true
}))
vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession: async (...args: unknown[]) => {
    calls.push(args[3])
    return { outcome: 'deleted' }
  }
}))

it('skips a batch delete when the chat becomes ineligible during the host check', async ({
  onTestFinished
}) => {
  onTestFinished(() => replaceRuntimeEnvironmentRevisions([]))
  replaceRuntimeEnvironmentRevisions([{ id: 'other', createdAt: 10 }])
  const deleteChat = renderHook(() => useDeleteOrcaChat()).result.current
  let selected = true
  const deletion = deleteChat({
    hostId: 'runtime:other',
    sessionId: 'reopened',
    pairingRevision: 10,
    confirmedBatch: { stillSelected: () => selected }
  })
  selected = false
  expect(await deletion).toBe(false)
})

it('pins a relayed WSL host chat delete to its paired machine, following only same-host rotations', async ({
  onTestFinished
}) => {
  const id = 'windows'
  const hostId = toRuntimeExecutionHostId('relayed-wsl:windows:wsl%3Aubuntu')
  onTestFinished(() => replaceRuntimeEnvironmentRevisions([]))
  replaceRuntimeEnvironmentRevisions([{ id, createdAt: 10 }])
  replaceRuntimeEnvironmentRevisions([{ id, createdAt: 10, pairingRevision: 20 }], {
    retired: [],
    sameHost: [{ id, fromRevision: 10, toRevision: 20 }]
  })
  const deleteChat = renderHook(() => useDeleteOrcaChat()).result.current
  expect(await deleteChat({ hostId, sessionId: 'listed', pairingRevision: 10 })).toBe(true)
  expect(await deleteChat({ hostId, sessionId: 'bot-row' })).toBe(true)
  expect(calls).toEqual([
    { expectedEnvironmentPairingRevision: 20 },
    { expectedEnvironmentPairingRevision: 20 }
  ])
})
