/**
 * A runtime pane whose terminal still runs inside an older Orca's relay: it reattaches through
 * main's legacy relay bridge, and hands every other connect to the managed server's transport.
 * COMPAT(legacy-relay-bridge): revisit 2027-01-15, with src/main/ssh/legacy-relay/.
 *
 * When the bridge answers that the terminal is gone, the pane gets the host's "session expired"
 * error, which retires its binding and starts a fresh shell on the managed server. When the relay
 * can't be reached, the pane stays bound and reattaches once it can: loss of contact is never exit.
 */
import type { LegacyRelayBridgeAttachResult } from '#shared/remote-runtime/relay/legacy-relay-bridge-contract'
import type { PtyConnectResult, PtyTransport } from '../pty-transport-types'
import type { RemoteRuntimeSnapshotRequestOptions } from '../../../../runtime/hosted-terminals/snapshots/remote-terminal-snapshot-contracts'
import { SSH_SESSION_EXPIRED_ERROR } from '../host-ownership/ssh-session-gone-verdict'
import {
  closeLegacyRelayBridgedPane,
  isLegacyRelayPaneClosing,
  legacyRelayBridgedPane,
  legacyRelayBackendEpoch,
  legacyRelayBackendLost,
  onLegacyRelayBridgedPanesChanged,
  legacyRelayPortEpoch
} from '@/store/terminals/pty/legacy-relay-bridge-panes'
import { legacyRelayBridgeUnreachableMessage } from './legacy-relay-bridge-copy'

type Callbacks = Parameters<PtyTransport['connect']>[0]['callbacks']

async function attachViewer(
  api: NonNullable<typeof window.api.legacyRelayBridge>,
  ptyId: string,
  replayInStream = false
): Promise<LegacyRelayBridgeAttachResult> {
  if (legacyRelayBackendLost()) {
    return { status: 'unverifiable' }
  }
  try {
    return await api.attach(replayInStream ? { ptyId, replayInStream } : { ptyId })
  } catch (error) {
    if (!window.api.ssh?.onBackendConnectionChanged) {
      throw error
    }
    return { status: 'unverifiable' }
  }
}

// A replaced port needs a new replay, but only a replaced backend can reuse acquisition ids.
function trackAttach(ptyId: string) {
  const backend = legacyRelayBackendEpoch()
  const port = legacyRelayPortEpoch()
  return (
    mounted: boolean,
    result: LegacyRelayBridgeAttachResult
  ): 'current' | 'replaced' | 'gone' => {
    if (backend !== legacyRelayBackendEpoch()) {
      return 'gone'
    }
    if (mounted && port === legacyRelayPortEpoch()) {
      return 'current'
    }
    if (result.status === 'attached') {
      window.api.legacyRelayBridge?.detach({ ptyId, acquisitionId: result.acquisitionId })
    }
    return mounted ? 'replaced' : 'gone'
  }
}

export function createLegacyRelayBridgeTransport(ptyId: string, inner: PtyTransport): PtyTransport {
  const api = window.api.legacyRelayBridge
  let mode: 'pending' | 'bridge' | 'inner' = 'pending'
  /** The viewer main counted for this pane's attach; null while not attached. */
  let viewer: number | null = null
  let callbacks: Callbacks | null = null
  let unsubscribe: (() => void)[] = []
  let reattaching = false
  let reattachQueued = false
  let unreachableMessage: string | null = null
  let lastState: 'live' | 'unverifiable' | null = null
  /** Bumped by release, so an attach answered after the pane left hands its viewer back. */
  let epoch = 0

  const dropViewer = (): void => {
    if (viewer !== null) {
      api?.detach({ ptyId, acquisitionId: viewer })
    }
    viewer = null
  }

  /** Issue order of this pane's attaches, and which one the held viewer came from. */
  const seqs = { issued: 0, viewer: 0 }

  // The newest issued attach retains its viewer regardless of reply order; release every other viewer.
  const adoptViewer = (seq: number, acquisitionId: number): void => {
    if (seq < seqs.viewer) {
      api?.detach({ ptyId, acquisitionId })
      return
    }
    if (viewer !== null && viewer !== acquisitionId) {
      api?.detach({ ptyId, acquisitionId: viewer })
    }
    viewer = acquisitionId
    seqs.viewer = seq
  }

  const release = (): void => {
    epoch += 1
    unsubscribe.forEach((dispose) => dispose())
    unsubscribe = []
    dropViewer()
  }

  const showUnreachable = (): void => {
    if (unreachableMessage === null) {
      unreachableMessage = legacyRelayBridgeUnreachableMessage()
      callbacks?.onError?.(unreachableMessage)
    }
  }

  const clearUnreachable = (): void => {
    if (unreachableMessage !== null) {
      const message = unreachableMessage
      unreachableMessage = null
      callbacks?.onErrorCleared?.(message)
    }
  }

  const reattach = async (): Promise<void> => {
    if (!api || mode !== 'bridge' || unsubscribe.length === 0 || isLegacyRelayPaneClosing(ptyId)) {
      return
    }
    if (reattaching) {
      // The ask in flight may reach a bridge that was replaced since; ask again once it answers.
      reattachQueued = true
      return
    }
    reattaching = true
    const attachState = trackAttach(ptyId)
    const at = epoch
    const seq = ++seqs.issued
    try {
      // Replay in stream order: applying the reply’s screen would erase relay output printed after it.
      const result = await attachViewer(api, ptyId, true)
      if (attachState(at === epoch && mode === 'bridge', result) !== 'current') {
        return
      }
      if (result.status === 'attached') {
        adoptViewer(seq, result.acquisitionId)
        clearUnreachable()
        callbacks?.onConnect?.()
      } else if (result.status === 'exited' || result.status === 'not-bridged') {
        clearUnreachable()
        callbacks?.onExit?.(-1)
      } else if (window.api.ssh?.onBackendConnectionChanged) {
        showUnreachable()
      }
    } finally {
      reattaching = false
      if (reattachQueued) {
        reattachQueued = false
        if (viewer === null && at === epoch && !legacyRelayBackendLost()) {
          void reattach()
        }
      }
    }
  }

  const subscribe = (): void => {
    if (!api || unsubscribe.length > 0) {
      return
    }
    let port = legacyRelayPortEpoch()
    unsubscribe = [
      api.onData((event) => {
        if (mode === 'bridge' && event.ptyId === ptyId) {
          callbacks?.onData?.(event.data)
        }
      }),
      api.onReplay((event) => {
        // The first snapshot can arrive on the port before the attach reply over main.
        const opening = lastState === null && window.api.ssh?.onBackendConnectionChanged
        const receiving = viewer !== null || reattaching || opening
        if (mode === 'bridge' && receiving && event.ptyId === ptyId) {
          callbacks?.onReplayData?.(event.replay)
        }
      }),
      api.onExit((event) => {
        if (mode === 'bridge' && event.ptyId === ptyId) {
          clearUnreachable()
          release()
          callbacks?.onExit?.(event.code)
        }
      }),
      onLegacyRelayBridgedPanesChanged(() => {
        const pane = legacyRelayBridgedPane(ptyId)
        if (mode !== 'bridge') {
          return
        }
        if (legacyRelayBackendLost()) {
          viewer = null
          lastState = 'unverifiable'
          reattachQueued = false
          showUnreachable()
          return
        }
        // Both a new bridge and a new port need a replay even when the lease is still live.
        if (!pane || port !== legacyRelayPortEpoch()) {
          port = legacyRelayPortEpoch()
          lastState = pane?.state ?? null
          dropViewer()
          void reattach()
          return
        }
        const previous = lastState
        lastState = pane.state
        if (pane.state === 'unverifiable') {
          dropViewer()
          showUnreachable()
        } else if (viewer === null && previous !== 'live') {
          // Only on the change to live: a terminal that refuses to attach waits for the next one.
          void reattach()
        }
      })
    ]
  }

  const connectBridged = async (next: Callbacks): Promise<PtyConnectResult | undefined> => {
    callbacks = next
    if (!api) {
      next.onError?.(`${SSH_SESSION_EXPIRED_ERROR}: legacy relay bridge unavailable`)
      return undefined
    }
    mode = 'bridge'
    lastState = null
    subscribe()
    const attachState = trackAttach(ptyId)
    const at = epoch
    const seq = ++seqs.issued
    const result = await attachViewer(api, ptyId)
    const state = attachState(at === epoch && mode === 'bridge', result)
    if (state === 'gone') {
      return undefined
    }
    if (state === 'replaced') {
      return { id: ptyId, isReattach: true, replay: '' }
    }
    if (result.status === 'exited' || result.status === 'not-bridged') {
      release()
      mode = 'pending'
      next.onError?.(`${SSH_SESSION_EXPIRED_ERROR}: the older relay no longer runs this terminal`)
      return undefined
    }
    next.onConnect?.()
    lastState = result.status === 'attached' ? 'live' : 'unverifiable'
    if (result.status === 'unverifiable') {
      showUnreachable()
      return { id: ptyId, isReattach: true, replay: '' }
    }
    adoptViewer(seq, result.acquisitionId)
    return { id: ptyId, isReattach: true, replay: result.replay }
  }

  const bridged = (): boolean => mode === 'bridge'
  const writeBridged = (data: string): boolean => {
    if (legacyRelayBackendLost()) {
      return false
    }
    api?.write({ ptyId, data })
    return viewer !== null
  }
  const innerRecoveryState = inner.getRecoveryState?.bind(inner)
  const innerSnapshotOutcome = inner.serializeBufferOutcome?.bind(inner)

  return {
    ...(innerRecoveryState
      ? {
          getRecoveryState: () =>
            bridged()
              ? { phase: viewer !== null ? 'connected' : 'recovering', epoch: 0, attempt: 0 }
              : innerRecoveryState()
        }
      : {}),
    ...(innerSnapshotOutcome
      ? {
          serializeBufferOutcome: (opts?: RemoteRuntimeSnapshotRequestOptions) =>
            bridged()
              ? Promise.resolve({
                  availability: { kind: 'unknown-legacy-host' as const },
                  snapshot: null
                })
              : innerSnapshotOutcome(opts)
        }
      : {}),
    getConnectionId: () => (bridged() ? null : inner.getConnectionId?.()),
    ownsRecovery: () => (bridged() ? false : (inner.ownsRecovery?.() ?? false)),
    retryRecovery: (askedByUser) =>
      bridged() ? false : (inner.retryRecovery?.(askedByUser) ?? false),
    reopenAfterHostReturned: (refusal) =>
      !bridged() && (inner.reopenAfterHostReturned?.(refusal) ?? false),
    setOutputPaused: (paused, replayNeeded) => {
      if (!bridged()) {
        return inner.setOutputPaused?.(paused) ?? false
      }
      if (!api) {
        return false
      }
      api.setOutputPaused({ ptyId, paused, ...(replayNeeded ? { replayNeeded } : {}) })
      return true
    },
    connect: (options) => {
      if (options.sessionId === ptyId) {
        return connectBridged(options.callbacks)
      }
      mode = 'inner'
      release()
      return inner.connect(options)
    },
    attach: (options) => {
      if (options.existingPtyId === ptyId) {
        void connectBridged(options.callbacks)
        return
      }
      mode = 'inner'
      inner.attach(options)
    },
    disconnect: () => {
      if (bridged()) {
        release()
        callbacks?.onDisconnect?.()
        return
      }
      inner.disconnect()
    },
    sendInput: (data, inputKind) =>
      bridged() ? writeBridged(data) : inner.sendInput(data, inputKind),
    sendInputImmediate: (data, options) =>
      bridged() ? writeBridged(data) : inner.sendInputImmediate(data, options),
    sendInputAccepted: async (data, inputKind, options) => {
      if (bridged()) {
        return writeBridged(data)
      }
      return inner.sendInputAccepted
        ? inner.sendInputAccepted(data, inputKind, options)
        : inner.sendInput(data, inputKind)
    },
    resize: (cols, rows, meta) => {
      if (bridged()) {
        api?.resize({ ptyId, cols, rows })
        return viewer !== null
      }
      return inner.resize(cols, rows, meta)
    },
    isConnected: () => (bridged() ? viewer !== null : inner.isConnected()),
    isGridHoldKnown: () => bridged() || (inner.isGridHoldKnown?.() ?? true),
    getPtyId: () => (bridged() ? ptyId : inner.getPtyId()),
    getPtyIncarnationId: () => (bridged() ? null : (inner.getPtyIncarnationId?.() ?? null)),
    isConnectPending: () => (bridged() ? false : (inner.isConnectPending?.() ?? false)),
    // Why not pending: selecting the bridge never drains the inner hold.
    isHoldingInput: () => mode === 'inner' && (inner.isHoldingInput?.() ?? false),
    hasUndeliveredInput: () => mode === 'inner' && (inner.hasUndeliveredInput?.() ?? false),
    takesInput: () => mode === 'inner' && (inner.takesInput?.() ?? false),
    getRuntimeEnvironmentId: () => (bridged() ? null : (inner.getRuntimeEnvironmentId?.() ?? null)),
    getExecutionHostId: () => (bridged() ? null : (inner.getExecutionHostId?.() ?? null)),
    onExecutionHostChange: (listener) => inner.onExecutionHostChange?.(listener) ?? (() => {}),
    getRemotePlatform: () => (bridged() ? null : (inner.getRemotePlatform?.() ?? null)),
    claimViewport: (cols, rows) =>
      bridged() ? false : (inner.claimViewport?.(cols, rows) ?? false),
    serializeBuffer: async (opts) => (bridged() ? null : (inner.serializeBuffer?.(opts) ?? null)),
    preserve: () => {
      if (!bridged()) {
        inner.preserve?.()
      }
    },
    detach: (options) => {
      if (bridged()) {
        release()
        return
      }
      inner.detach?.(options)
    },
    destroy: (options) => {
      if (bridged()) {
        // An explicit pane close: stop the shell, as the other transports' destroy does.
        void closeLegacyRelayBridgedPane(ptyId)
      }
      if (bridged() || mode === 'pending') {
        release()
        mode = 'pending'
        return
      }
      return inner.destroy?.(options)
    },
    abandonPreconnectInput: () => inner.abandonPreconnectInput?.(),
    notifyErrorSurfaceDismissed: (message) => inner.notifyErrorSurfaceDismissed?.(message)
  }
}
