import { expect, vi } from 'vitest'
import type { Mock } from 'vitest'
import { toRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import type {
  RuntimeMobileSessionClientTab,
  RuntimeMobileSessionTerminalTab
} from '../../../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsResult } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { UNPUBLISHED_WORKTREE_PUBLICATION_EPOCH } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamFrame,
  decodeTerminalStreamJson,
  encodeTerminalStreamFrame,
  encodeTerminalStreamText
} from '../../../../../../shared/terminal/stream/terminal-stream-protocol'
import type { PtyTransport, PtyTransportRecoveryState } from '../pty-transport-types'
import type { MultiplexSubscriptionCallbacks } from './remote-runtime-pty-transport-stream-fixtures'

type HostSurface = 'ready' | 'pending' | 'unpublished'

type NoPtyHost = {
  pty: boolean
  surface: HostSurface
  handle: string
  incarnationId: string | null
  /** A user activation gives the surface its PTY back. */
  userActivationWakes: boolean
  /** Refusals wait for refuseHeld() instead of arriving at once. */
  holdRefusals: boolean
  /** Every activate and list call fails with this message: liveness unknown. */
  failInventory: string | null
  /** Answers terminal.send calls (the one-shot input RPC). */
  answerSend: null | (() => Promise<unknown>)
}

// The host waits for a PTY (up to 10 s) before refusing; any wait keeps a refusal loop off the microtask queue.
const HOST_PTY_WAIT_MS = 10

/**
 * A host owning one web pane (host-tab-1::pane:1) whose terminal can lose its PTY. A subscribe to a
 * handle without a PTY is refused the way the host refuses it: binary Error, JSON error, JSON end.
 */
export function installNoPtyHost(
  mocks: {
    runtimeCall: Mock
    subscriptionSendBinary: Mock
    emitSnapshot: (streamId: number, data: string) => void
  },
  getCallbacks: () => MultiplexSubscriptionCallbacks
) {
  const host: NoPtyHost = {
    pty: true,
    surface: 'ready',
    handle: 'terminal-1',
    incarnationId: 'inc-1',
    userActivationWakes: false,
    holdRefusals: false,
    failInventory: null,
    answerSend: null
  }
  const activations: string[] = []
  const heldRefusals: number[] = []
  let version = 1

  function paneTab(): RuntimeMobileSessionClientTab {
    const base: RuntimeMobileSessionTerminalTab = {
      type: 'terminal',
      id: 'host-tab-1::pane:1',
      parentTabId: 'host-tab-1',
      leafId: 'pane:1',
      title: 'Terminal',
      isActive: true
    }
    if (host.surface !== 'ready') {
      return { ...base, status: 'pending-handle', terminal: null }
    }
    return {
      ...base,
      status: 'ready',
      terminal: host.handle,
      ...(host.incarnationId ? { incarnationId: host.incarnationId } : {})
    }
  }

  function snapshot(): RuntimeMobileSessionTabsResult {
    return {
      worktree: 'wt-1',
      publicationEpoch:
        host.surface === 'unpublished' ? UNPUBLISHED_WORKTREE_PUBLICATION_EPOCH : 'epoch-1',
      snapshotVersion: ++version,
      activeGroupId: null,
      activeTabId: 'host-tab-1::pane:1',
      activeTabType: 'terminal',
      tabs: host.surface === 'unpublished' ? [] : [paneTab()]
    }
  }

  function respond(result: unknown): void {
    getCallbacks()?.onResponse({ ok: true, result })
  }

  function refuse(streamId: number): void {
    getCallbacks()?.onBinary?.(
      encodeTerminalStreamFrame({
        opcode: TerminalStreamOpcode.Error,
        streamId,
        seq: 0,
        payload: encodeTerminalStreamText('no_connected_pty')
      })
    )
    respond({ type: 'error', streamId, message: 'no_connected_pty' })
    respond({ type: 'end', streamId })
  }

  mocks.runtimeCall.mockImplementation(
    async (request: { method: string; params?: { intent?: string } }) => {
      if (
        host.failInventory &&
        (request.method === 'session.tabs.activate' || request.method === 'session.tabs.list')
      ) {
        throw new Error(host.failInventory)
      }
      if (request.method === 'session.tabs.activate') {
        const intent = request.params?.intent
        activations.push(intent ?? 'none')
        if (host.userActivationWakes && intent === 'user') {
          host.pty = true
          host.surface = 'ready'
        }
        return { ok: true, result: snapshot() }
      }
      if (request.method === 'session.tabs.list') {
        return { ok: true, result: snapshot() }
      }
      if (request.method === 'terminal.send' && host.answerSend) {
        return { ok: true, result: await host.answerSend() }
      }
      return { ok: true, result: {} }
    }
  )

  mocks.subscriptionSendBinary.mockImplementation((bytes: Uint8Array<ArrayBufferLike>) => {
    const frame = decodeTerminalStreamFrame(bytes)
    if (frame?.opcode !== TerminalStreamOpcode.Subscribe) {
      return
    }
    const { streamId, terminal } = decodeTerminalStreamJson<{
      streamId: number
      terminal: string
    }>(frame.payload)!
    const live = host.pty && host.surface === 'ready' && terminal === host.handle
    queueMicrotask(() => {
      if (live) {
        respond({ type: 'subscribed', streamId, capabilities: {} })
        mocks.emitSnapshot(streamId, 'prompt$ ')
      } else if (host.holdRefusals) {
        heldRefusals.push(streamId)
      } else {
        setTimeout(() => refuse(streamId), HOST_PTY_WAIT_MS)
      }
    })
  })

  /** RPCs and subscribes the pane has sent the host so far: the work a parked pane must not do. */
  function workSent(): number {
    const rpcs = mocks.runtimeCall.mock.calls.filter(([request]) =>
      ['session.tabs.activate', 'session.tabs.list'].includes(request.method)
    ).length
    const subscribes = mocks.subscriptionSendBinary.mock.calls.filter(
      ([bytes]) => decodeTerminalStreamFrame(bytes)?.opcode === TerminalStreamOpcode.Subscribe
    ).length
    return rpcs + subscribes
  }

  function subscribes(): string[] {
    return mocks.subscriptionSendBinary.mock.calls.flatMap(([bytes]) => {
      const frame = decodeTerminalStreamFrame(bytes)
      return frame?.opcode === TerminalStreamOpcode.Subscribe
        ? [decodeTerminalStreamJson<{ terminal: string }>(frame.payload)!.terminal]
        : []
    })
  }

  /** The host publishes its worktree, as every title/status change and census does. */
  async function publish(): Promise<void> {
    const { queueAcceptedWebSessionTerminalSnapshot } =
      await import('@/runtime/web-session-tabs-sync/terminal-handles/web-session-terminal-handle-events')
    queueAcceptedWebSessionTerminalSnapshot(snapshot(), 'env-1')
    await settle()
  }

  function refuseHeld(): void {
    for (const streamId of heldRefusals.splice(0)) {
      refuse(streamId)
    }
  }

  return { host, activations, snapshot, publish, refuseHeld, workSent, subscribes }
}

export async function settle(ms = 0): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  for (let i = 0; i < 10; i += 1) {
    await vi.advanceTimersByTimeAsync(0)
  }
}

// Why: a cold transport import can outlast one test's timeout on a busy host; load it in beforeAll.
export async function warmTransportImport(): Promise<void> {
  await import('../remote-runtime/remote-runtime-pty-transport')
}

/** Opens the mirrored pane on terminal-1 and records every recovery state it emits. */
export async function openMirroredPane(): Promise<{
  transport: PtyTransport
  states: PtyTransportRecoveryState[]
}> {
  const { createRemoteRuntimePtyTransport } =
    await import('../remote-runtime/remote-runtime-pty-transport')
  const transport = createRemoteRuntimePtyTransport('env-1', {
    worktreeId: 'wt-1',
    tabId: 'web-terminal-host-tab-1',
    leafId: 'pane:1'
  })
  const states: PtyTransportRecoveryState[] = []
  transport.attach({
    existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'),
    cols: 80,
    rows: 24,
    callbacks: { onRecoveryStateChange: (state) => states.push(state) }
  })
  await vi.waitFor(() => expect(transport.isConnected()).toBe(true), { timeout: 10_000 })
  return { transport, states }
}
