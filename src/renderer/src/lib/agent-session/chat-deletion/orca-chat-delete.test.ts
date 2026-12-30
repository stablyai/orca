// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { useAppStore } from '@/store'
import { useDeleteOrcaChat } from './orca-chat-delete'

const calls = vi.hoisted((): unknown[] => [])
const answer = vi.hoisted(() => ({ confirmed: true }))
vi.mock('@/lib/confirmation/confirmation-dialog-context', () => ({
  useConfirmationDialog: () => async () => answer.confirmed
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

it('never deletes from a close button unasked, even when delete confirms are skipped', async ({
  onTestFinished
}) => {
  const { settings } = useAppStore.getState()
  onTestFinished(() => {
    answer.confirmed = true
    useAppStore.setState({ settings })
  })
  useAppStore.setState({
    settings: { ...getDefaultSettings('/home/u'), skipDeleteChatConfirm: true }
  })
  answer.confirmed = false
  calls.length = 0
  const deleteChat = renderHook(() => useDeleteOrcaChat()).result.current
  expect(await deleteChat({ hostId: LOCAL_EXECUTION_HOST_ID, sessionId: 'tab' }, () => {})).toBe(
    false
  )
  expect(calls).toEqual([])
})
