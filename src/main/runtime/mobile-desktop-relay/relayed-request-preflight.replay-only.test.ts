import { describe, expect, it, vi } from 'vitest'
import { FOLDER_WORKSPACE_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { RemoteRuntimePassthroughSocket } from '../../../shared/remote-runtime/remote-runtime-passthrough-socket'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { MobileDesktopRelayHost, MobileDesktopRelayHosts } from './mobile-desktop-relay-hosts'
import type { RelayLink } from './mobile-desktop-relay-link'
import { runRelayedRequestPreflight } from './relayed-request-preflight'

const host: MobileDesktopRelayHost = {
  environmentId: 'wsl-1',
  fence: '1\0runtime-old',
  pairingRevision: 1,
  runtimeId: 'runtime-old',
  pairing: {
    v: 2,
    endpoint: 'wss://host.test',
    deviceToken: 'token',
    publicKeyB64: 'public-key'
  }
}

function setup(status: RuntimeRpcResponse<unknown>) {
  const reply = vi.fn()
  const hostCalls = {
    call: vi.fn<MobileDesktopRelayHosts['call']>(async () => status)
  }
  // SAFETY: this preflight path only exercises `call` on the relay host adapter.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: focused stub omits unused adapter methods.
  const hosts = hostCalls as unknown as MobileDesktopRelayHosts
  const socket: RemoteRuntimePassthroughSocket = {
    send: vi.fn(() => true),
    sendBinary: vi.fn(() => true),
    close: vi.fn()
  }
  const linkStub = {
    phone: { delegatedScope: 'runtime', reply },
    abortController: new AbortController(),
    channels: new Set(),
    replies: {
      text: (frame: string) => ({ frame, method: 'folderWorkspace.create' }),
      cancel: vi.fn()
    },
    antigravityCapabilities: {}
  }
  // SAFETY: runRelayedRequestPreflight consumes only these link fields in this test.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: focused fake supplies the fields exercised by preflight.
  const link = linkStub as unknown as RelayLink
  const outgoing = JSON.stringify({
    id: 'request-1',
    method: 'folderWorkspace.create',
    params: { clientMutationId: 'mutation-1', clientMutationReplayOnly: true }
  })
  return {
    reply,
    hosts,
    socket,
    outgoing,
    link,
    run: () =>
      runRelayedRequestPreflight({
        hosts,
        link,
        request: {
          id: 'request-1',
          method: 'folderWorkspace.create',
          params: { clientMutationId: 'mutation-1', clientMutationReplayOnly: true }
        },
        outgoing,
        socket,
        host,
        pendingGeneration: null,
        isCurrent: () => true,
        timeoutMs: 1_000
      })
  }
}

describe('relayed replay-only folder workspace requests', () => {
  it('checks replay support on the opened host identity before forwarding', async () => {
    const h = setup({
      id: 'status-1',
      ok: true,
      result: { capabilities: [FOLDER_WORKSPACE_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY] },
      _meta: { runtimeId: 'runtime-old' }
    })

    await expect(h.run()).resolves.toBe(h.outgoing)
    expect(h.hosts.call).toHaveBeenCalledWith(
      host,
      'status.get',
      undefined,
      expect.objectContaining({
        expected: { pairingRevision: 1, runtimeId: 'runtime-old' },
        audience: 'computer'
      })
    )
  })

  it('refuses before forwarding when the target runtime changed after the status read', async () => {
    const h = setup({
      id: 'status-2',
      ok: true,
      result: { capabilities: [FOLDER_WORKSPACE_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY] },
      _meta: { runtimeId: 'runtime-new' }
    })

    await expect(h.run()).resolves.toBeNull()
    expect(h.socket.send).not.toHaveBeenCalled()
    expect(h.reply).toHaveBeenCalledWith(
      expect.stringContaining('runtime_unavailable'),
      'folderWorkspace.create'
    )
  })

  it('refuses before forwarding when the selected host lacks replay-only support', async () => {
    const h = setup({
      id: 'status-3',
      ok: true,
      result: { capabilities: [] },
      _meta: { runtimeId: 'runtime-old' }
    })

    await expect(h.run()).resolves.toBeNull()
    expect(h.socket.send).not.toHaveBeenCalled()
    expect(h.reply).toHaveBeenCalledWith(
      expect.stringContaining('runtime_unavailable'),
      'folderWorkspace.create'
    )
  })
})
