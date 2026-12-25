// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { BOTS_GROUP_ATTACHMENTS_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import type { BotGroup } from '../../../../../shared/bots/bot-group'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  runtimeEnvironmentStatusFromSnapshot,
  type RuntimeEnvironmentStatus
} from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { RUNTIME_PROTOCOL_VERSION } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { useBotGroupComposerTransport } from '../use-bot-group-composer-transport'

const ENV_ID = 'env-bothost'
const HOST_NAME = 'omarchy-bothost'

const GROUP: BotGroup = {
  id: 'group-1',
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: BotGroupSchema narrows hostId to 'local', while paired-host catalog entries stamp a runtime ExecutionHostId at runtime.
  hostId: toRuntimeExecutionHostId(ENV_ID) as BotGroup['hostId'],
  name: 'Team',
  folder: 'team',
  folderWorkspaceId: 'folder-1',
  revision: 1,
  replyMode: { kind: 'all' },
  formerSessionIds: [],
  members: [
    {
      botId: 'bot-1',
      sessionId: 'session-1'
    }
  ],
  createdAt: 1
}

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

describe('useBotGroupComposerTransport capability handling', () => {
  it('allows attachments when the verified host supports them and keeps allowing them after disconnect', () => {
    setHostStatus(
      runtimeEnvironmentStatusFromSnapshot({
        environmentId: ENV_ID,
        pairingRevision: 1,
        sequence: 1,
        checkedAt: 100,
        status: runtimeStatus([BOTS_GROUP_ATTACHMENTS_RUNTIME_CAPABILITY]),
        verification: 'verified',
        transport: 'ready'
      })
    )
    const { result, rerender } = renderHook(() =>
      useBotGroupComposerTransport({
        roomId: 'room-1',
        threadId: undefined,
        group: GROUP,
        bots: [],
        chosen: undefined,
        onSent: vi.fn(),
        onError: vi.fn()
      })
    )
    expect(result.current.transport.acceptsImages).toBe(true)
    expect(result.current.transport.sessionPending).toBeUndefined()

    // Connection drops: verification becomes unavailable, but lastVerifiedRuntimeStatus is preserved.
    act(() => {
      setHostStatus(
        runtimeEnvironmentStatusFromSnapshot({
          environmentId: ENV_ID,
          pairingRevision: 1,
          sequence: 2,
          checkedAt: 200,
          status: runtimeStatus([BOTS_GROUP_ATTACHMENTS_RUNTIME_CAPABILITY]),
          verification: 'unavailable',
          transport: 'disconnected'
        })
      )
    })
    rerender()
    expect(result.current.transport.acceptsImages).toBe(true)
    expect(result.current.transport.sessionPending).toBeUndefined()
  })

  it('shows the update notice only when a verified host lacks the capability', async () => {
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
    const onError = vi.fn()
    const { result } = renderHook(() =>
      useBotGroupComposerTransport({
        roomId: 'room-1',
        threadId: undefined,
        group: GROUP,
        bots: [],
        chosen: undefined,
        onSent: vi.fn(),
        onError
      })
    )
    expect(result.current.transport.acceptsImages).toBe(false)
    expect(result.current.transport.sessionPending).toBe(true)
    expect(result.current.transport.sessionPendingNotice).toBe(
      `${HOST_NAME} needs an update to attach files in group chats.`
    )
    await expect(
      result.current.transport.send('hi', [{ id: 'img-1', path: '/tmp/a.png' }])
    ).resolves.toBe(false)
    expect(onError).toHaveBeenCalledWith(
      `${HOST_NAME} needs an update to attach files in group chats.`
    )
  })

  it('shows a can’t-reach notice instead of an update notice when host status is unknown', async () => {
    const onError = vi.fn()
    const { result } = renderHook(() =>
      useBotGroupComposerTransport({
        roomId: 'room-1',
        threadId: undefined,
        group: GROUP,
        bots: [],
        chosen: undefined,
        onSent: vi.fn(),
        onError
      })
    )
    expect(result.current.transport.acceptsImages).toBe(false)
    expect(result.current.transport.sessionPending).toBe(true)
    expect(result.current.transport.sessionPendingNotice).toBe(
      `Can't reach ${HOST_NAME}. Check that it's online and connected, then try again.`
    )
    expect(result.current.transport.sessionPendingNotice).not.toContain('needs an update')
    await expect(
      result.current.transport.send('hi', [{ id: 'img-1', path: '/tmp/a.png' }])
    ).resolves.toBe(false)
    expect(onError).toHaveBeenCalledWith(
      `Can't reach ${HOST_NAME}. Check that it's online and connected, then try again.`
    )
  })
})
