// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import {
  BOTS_ITEM_ATTACHMENT_STAGING_RUNTIME_CAPABILITY,
  BOTS_ITEM_COMMENT_ATTACHMENTS_RUNTIME_CAPABILITY
} from '../../../../../shared/bot-runtime-capabilities'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  runtimeEnvironmentStatusFromSnapshot,
  type RuntimeEnvironmentStatus
} from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { Bot } from '../../../../../shared/bot-types'
import { useBotItemCommentAttachments } from './use-bot-item-comment-attachments'

const ENV_ID = 'env-bothost'
const HOST_NAME = 'omarchy-bothost'
const BOT: Pick<Bot, 'hostId'> = {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: BotSchema narrows hostId to 'local', while paired-host catalog entries stamp a runtime ExecutionHostId at runtime.
  hostId: toRuntimeExecutionHostId(ENV_ID) as Bot['hostId']
}
const ITEM = { uid: 'item-1', chat: { id: 'chat-1', kind: 'home' as const, title: 'Chat' } }
const TARGET = { worktreeId: 'folder:1', runtimeEnvironmentId: ENV_ID }

function runtimeStatus(capabilities: string[]): RuntimeStatus {
  return {
    runtimeId: 'runtime-1',
    machineName: HOST_NAME,
    rendererGraphEpoch: 1,
    graphStatus: 'ready',
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    protocolVersion: RUNTIME_PROTOCOL_VERSION,
    capabilities
  }
}

function setHostStatus(entry?: RuntimeEnvironmentStatus): void {
  const runtimeStatusByEnvironmentId = new Map<string, RuntimeEnvironmentStatus>()
  if (entry) {
    runtimeStatusByEnvironmentId.set(ENV_ID, entry)
  }
  useAppStore.setState({
    runtimeEnvironments: [publicRuntimeEnvironment({ id: ENV_ID, name: HOST_NAME })],
    runtimeStatusByEnvironmentId
  })
}

const initialEnvironments = useAppStore.getState().runtimeEnvironments
const initialStatuses = useAppStore.getState().runtimeStatusByEnvironmentId

beforeEach(() => {
  setHostStatus(undefined)
})

afterEach(() => {
  cleanup()
  useAppStore.setState({
    runtimeEnvironments: initialEnvironments,
    runtimeStatusByEnvironmentId: initialStatuses
  })
})

describe('useBotItemCommentAttachments capability handling', () => {
  it('allows attachments when verified with capability and keeps allowing after disconnect', () => {
    setHostStatus(
      runtimeEnvironmentStatusFromSnapshot({
        environmentId: ENV_ID,
        pairingRevision: 1,
        sequence: 1,
        checkedAt: 100,
        status: runtimeStatus([
          BOTS_ITEM_COMMENT_ATTACHMENTS_RUNTIME_CAPABILITY,
          BOTS_ITEM_ATTACHMENT_STAGING_RUNTIME_CAPABILITY
        ]),
        verification: 'verified',
        transport: 'ready'
      })
    )
    const { result, rerender } = renderHook(() => useBotItemCommentAttachments(BOT, ITEM, TARGET))
    expect(result.current.blocked).toBeNull()
    expect(result.current.session?.runtimeEnvironmentId).toBe(ENV_ID)

    act(() => {
      setHostStatus(
        runtimeEnvironmentStatusFromSnapshot({
          environmentId: ENV_ID,
          pairingRevision: 1,
          sequence: 2,
          checkedAt: 200,
          status: runtimeStatus([
            BOTS_ITEM_COMMENT_ATTACHMENTS_RUNTIME_CAPABILITY,
            BOTS_ITEM_ATTACHMENT_STAGING_RUNTIME_CAPABILITY
          ]),
          verification: 'unavailable',
          transport: 'disconnected'
        })
      )
    })
    rerender()
    expect(result.current.blocked).toBeNull()
    expect(result.current.session?.runtimeEnvironmentId).toBe(ENV_ID)
  })

  it('shows the update notice only when a verified host lacks the capability', () => {
    setHostStatus(
      runtimeEnvironmentStatusFromSnapshot({
        environmentId: ENV_ID,
        pairingRevision: 1,
        sequence: 1,
        checkedAt: 100,
        status: runtimeStatus([]),
        verification: 'verified',
        transport: 'ready'
      })
    )
    const { result } = renderHook(() => useBotItemCommentAttachments(BOT, ITEM, TARGET))
    expect(result.current.session).toBeNull()
    expect(result.current.blocked).toBe(`${HOST_NAME} needs an update to attach files to comments.`)
  })

  it('shows a can’t-reach notice instead of an update notice when host status is unknown', () => {
    const { result } = renderHook(() => useBotItemCommentAttachments(BOT, ITEM, TARGET))
    expect(result.current.session).toBeNull()
    expect(result.current.blocked).toBe(
      `Can't reach ${HOST_NAME}. Check that it's online and connected, then try again.`
    )
    expect(result.current.blocked).not.toContain('needs an update')
  })

  it('drops prior verified capabilities and shows can’t-reach when host contact is revoked', () => {
    setHostStatus(
      runtimeEnvironmentStatusFromSnapshot({
        environmentId: ENV_ID,
        pairingRevision: 1,
        sequence: 2,
        checkedAt: 200,
        status: runtimeStatus([]),
        verification: 'blocked',
        retired: true,
        transport: 'disconnected'
      })
    )
    const { result } = renderHook(() => useBotItemCommentAttachments(BOT, ITEM, TARGET))
    expect(result.current.session).toBeNull()
    expect(result.current.blocked).toBe(
      `Can't reach ${HOST_NAME}. Check that it's online and connected, then try again.`
    )
  })
})
