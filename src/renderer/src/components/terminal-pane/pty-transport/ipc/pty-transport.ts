import { watchAttachMiss } from './ipc-pty-attach-miss-hold'
import { getConnectionExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { attachIpcPty } from './ipc-pty-attach'
import { connectIpcPty } from './ipc-pty-connect'
import { createLocalPtySessionMetadataTracker } from './local-pty-effective-shell'
import { createIpcPtySessionHandlers } from './ipc-pty-session-handlers'
import { markTerminalProviderSessionLive } from '../../../terminal/provider-snapshots/terminal-provider-snapshot-revived-reask'
import { createPtyInputWriteQueue } from '../input/pty-input-write-queue'
import { createPtyOutputProcessor } from '../output/pty-output-processor'
import { createPtyPreconnectInputBuffer } from '../input/pty-preconnect-input-buffer'
import {
  clearPtyDetachedFromWindow,
  writeAcceptedPtyOrHoldDuringRelease,
  writePtyOrHoldDuringRelease
} from '../../../../runtime/window-ownership/pty-ownership-release-hold'
import type { IpcPtyTransportOptions, PtyTransport } from '../pty-transport-types'
import type { TerminalInputKind } from '../../../../../../shared/terminal/input/terminal-input-kind'

export function createIpcPtyTransport(opts: IpcPtyTransportOptions = {}): PtyTransport {
  const { connectionId } = opts
  let connected = false
  let destroyed = false
  let onAbandonedConnect: ((ptyId: string) => boolean) | undefined
  let ptyId: string | null = null
  const localMetadata = createLocalPtySessionMetadataTracker({
    connectionId,
    cwd: opts.cwd,
    initialShell: opts.shellOverride ?? opts.localEffectiveShell
  })
  let lifecycleGeneration = 0
  let pendingConnectGeneration: number | null = null
  let lastExitGeneration: number | null = null
  let suppressAttentionEvents = false
  let storedCallbacks: Parameters<PtyTransport['connect']>[0]['callbacks'] = {}
  const preconnectInputBuffer =
    opts.bufferInputUntilConnect || opts.preconnectInput?.length
      ? createPtyPreconnectInputBuffer(opts.preconnectInput)
      : null

  const inputWriteQueue = createPtyInputWriteQueue({
    isWritable: (id) => !destroyed && connected && ptyId === id,
    write: writePtyOrHoldDuringRelease,
    writeAccepted: writeAcceptedPtyOrHoldDuringRelease,
    onDrainFailure: (id) => {
      if (ptyId === id) {
        storedCallbacks.onWriteUnavailable?.()
      }
    }
  })
  const advancePtyLifecycle = (): number => {
    lifecycleGeneration += 1
    lastExitGeneration = null
    inputWriteQueue.clear()
    return lifecycleGeneration
  }
  const outputProcessor = createPtyOutputProcessor({
    onTitleChange: opts.onTitleChange,
    onBell: opts.onBell,
    onAgentBecameIdle: (title, meta) => {
      if (!suppressAttentionEvents) {
        opts.onAgentBecameIdle?.(title, meta)
      }
    },
    onAgentBecameWorking: opts.onAgentBecameWorking,
    onAgentExited: opts.onAgentExited,
    onAgentStatus: opts.onAgentStatus
  })
  const handlers = createIpcPtySessionHandlers({
    outputProcessor,
    getPtyId: () => ptyId,
    getCallbacks: () => storedCallbacks,
    getSuppressAttentionEvents: () => suppressAttentionEvents,
    markExited: () => {
      localMetadata.onExit(ptyId)
      advancePtyLifecycle()
      lastExitGeneration = lifecycleGeneration
      connected = false
      ptyId = null
      preconnectInputBuffer?.clear()
    },
    onPtyExit: opts.onPtyExit
  })
  const bind = (id: string): void => {
    ptyId = id
    connected = true
    clearPtyDetachedFromWindow(id)
    localMetadata.onBind(id)
    markTerminalProviderSessionLive(id)
  }
  const setCallbacks = (callbacks: typeof storedCallbacks): void => {
    storedCallbacks = callbacks
  }
  const dropPreconnectInput = (reason: string): void => {
    if (preconnectInputBuffer?.hasPendingInput()) {
      console.warn(
        `[pty-transport] dropped keys typed while the terminal was connecting: ${reason}`
      )
    }
    preconnectInputBuffer?.clear()
  }
  const flushPreconnectInput = async (): Promise<void> => {
    if (!preconnectInputBuffer?.isBuffering()) {
      return
    }
    const id = ptyId
    if (destroyed || !connected || !id) {
      // Why: a closed pane's keys have no owner; only a failed attach is worth reporting.
      if (destroyed) {
        preconnectInputBuffer.clear()
      } else {
        dropPreconnectInput('the terminal did not attach')
      }
      return
    }
    if (opts.releasePreconnectInput && !opts.releasePreconnectInput()) {
      dropPreconnectInput('startup work appeared before it attached')
      return
    }
    await preconnectInputBuffer.flush({
      isCurrent: () => !destroyed && connected && ptyId === id,
      sendInput: (data, inputKind) => inputWriteQueue.enqueue(id, data, inputKind),
      sendInputImmediate: (data) => inputWriteQueue.enqueueQueryReply(id, data),
      ...(connectionId
        ? {}
        : {
            sendInputAccepted: (data: string, inputKind: TerminalInputKind) =>
              inputWriteQueue.enqueueAccepted(id, data, inputKind)
          })
    })
  }

  return {
    getPendingEscapeTailAnsi: outputProcessor.getPendingEscapeTailAnsi,
    connect: async (options) => {
      const connectGeneration = advancePtyLifecycle()
      pendingConnectGeneration = connectGeneration
      const attachMiss = watchAttachMiss(options)
      try {
        return await connectIpcPty(attachMiss.options, {
          transportOptions: opts,
          handlers,
          isDestroyed: () => destroyed || lifecycleGeneration !== connectGeneration,
          isExpectedExitCurrent: () =>
            !destroyed &&
            lastExitGeneration === lifecycleGeneration &&
            lifecycleGeneration === connectGeneration + 1,
          ownsPtyId: (id) => !destroyed && connected && ptyId === id,
          handleExplicitlyClosedConnect: (id) => destroyed && (onAbandonedConnect?.(id) ?? false),
          bind,
          noteEffectiveShell: localMetadata.noteEffectiveShell,
          isCurrent: (id) => lifecycleGeneration === connectGeneration && connected && ptyId === id,
          setCallbacks,
          getCallbacks: () => storedCallbacks
        })
      } finally {
        if (pendingConnectGeneration === connectGeneration) {
          pendingConnectGeneration = null
        }
        if (lifecycleGeneration === connectGeneration && !attachMiss.awaitsReattach()) {
          await flushPreconnectInput()
        }
      }
    },

    isConnectPending: () =>
      !destroyed && ptyId === null && pendingConnectGeneration === lifecycleGeneration,

    attach: (options) => {
      const attachGeneration = advancePtyLifecycle()
      try {
        attachIpcPty(options, {
          handlers,
          outputProcessor,
          isDestroyed: () => destroyed || lifecycleGeneration !== attachGeneration,
          bind,
          noteEffectiveShell: localMetadata.noteEffectiveShell,
          isCurrent: (id) => lifecycleGeneration === attachGeneration && connected && ptyId === id,
          setCallbacks,
          setSuppressAttentionEvents: (value) => {
            suppressAttentionEvents = value
          }
        })
      } catch (error) {
        preconnectInputBuffer?.clear()
        throw error
      }
      if (lifecycleGeneration === attachGeneration) {
        void flushPreconnectInput()
      }
    },

    isHoldingInput: () => !destroyed && preconnectInputBuffer?.isBuffering() === true,

    abandonPreconnectInput() {
      dropPreconnectInput('its pending connection was abandoned')
    },

    disconnect() {
      advancePtyLifecycle()
      preconnectInputBuffer?.clear()
      const id = ptyId
      connected = false
      ptyId = null
      handlers.clearAccumulatedState()
      if (id) {
        localMetadata.onExit(id)
        try {
          window.api.pty.kill(id)
        } finally {
          handlers.unregisterAll(id)
          storedCallbacks.onDisconnect?.()
        }
      }
    },

    detach(options) {
      advancePtyLifecycle()
      outputProcessor.disposePendingSideEffectGauge()
      handlers.clearAccumulatedState()
      preconnectInputBuffer?.clear()
      if (ptyId) {
        if (options?.preserveExitObserver === false) {
          handlers.unregisterAll(ptyId)
        } else {
          handlers.unregisterData(ptyId)
        }
      }
      connected = false
      ptyId = null
      storedCallbacks = {}
    },

    sendInput(data, inputKind) {
      if (!destroyed && inputKind === 'driving') {
        opts.onDrivingInputAttempt?.(ptyId)
      }
      if (!destroyed && preconnectInputBuffer?.isBuffering()) {
        return preconnectInputBuffer.enqueue(data, 'ordinary', inputKind, opts.onPreconnectInput)
      }
      return !destroyed && connected && ptyId
        ? inputWriteQueue.enqueue(ptyId, data, inputKind)
        : false
    },

    sendInputImmediate(data) {
      if (!destroyed && preconnectInputBuffer?.isBuffering()) {
        return preconnectInputBuffer.enqueue(
          data,
          'immediate',
          'query-reply',
          opts.onPreconnectInput
        )
      }
      return !destroyed && connected && ptyId
        ? inputWriteQueue.enqueueQueryReply(ptyId, data)
        : false
    },

    ...(connectionId
      ? {}
      : {
          async sendInputAccepted(data: string, inputKind: TerminalInputKind): Promise<boolean> {
            if (!destroyed && inputKind === 'driving') {
              opts.onDrivingInputAttempt?.(ptyId)
            }
            if (!destroyed && preconnectInputBuffer?.isBuffering()) {
              return preconnectInputBuffer.enqueueAccepted(data, inputKind, opts.onPreconnectInput)
            }
            if (destroyed || !connected || !ptyId) {
              return false
            }
            return inputWriteQueue.enqueueAccepted(ptyId, data, inputKind)
          }
        }),

    claimViewport(cols, rows) {
      if (!connected || !ptyId) {
        return false
      }
      window.api.pty.claimViewport(ptyId, cols, rows)
      return true
    },

    resize(cols, rows, meta) {
      if (!connected || !ptyId) {
        return false
      }
      window.api.pty.resize(ptyId, cols, rows)
      if (meta?.claim) {
        window.api.pty.claimViewport(ptyId, cols, rows)
      }
      return true
    },

    isConnected: () => connected,
    getPtyId: () => ptyId,
    getConnectionId: () => connectionId ?? null,
    getExecutionHostId: () => getConnectionExecutionHostId(connectionId),
    getRuntimeEnvironmentId: () => null,
    getLocalSessionMetadata: localMetadata.getMetadata,
    resetCrossChunkParserState: outputProcessor.resetAgentStatusCarry,

    destroy(options) {
      onAbandonedConnect ??= options?.onAbandonedConnect
      destroyed = true
      try {
        this.disconnect()
      } finally {
        outputProcessor.disposePendingSideEffectGauge()
      }
    }
  }
}
