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
import type { IpcPtyTransportOptions, PtyTransport } from '../pty-transport-types'
import type { TerminalInputKind } from '../../../../../../shared/terminal/input/terminal-input-kind'

export function createIpcPtyTransport(opts: IpcPtyTransportOptions = {}): PtyTransport {
  const {
    connectionId,
    shellOverride,
    onPtyExit,
    onTitleChange,
    onBell,
    onAgentBecameIdle,
    onAgentBecameWorking,
    onAgentExited,
    onAgentStatus
  } = opts
  let connected = false
  let destroyed = false
  let onAbandonedConnect: ((ptyId: string) => boolean) | undefined
  let ptyId: string | null = null
  const localMetadata = createLocalPtySessionMetadataTracker({
    connectionId,
    cwd: opts.cwd,
    initialShell: shellOverride ?? opts.localEffectiveShell
  })
  let lifecycleGeneration = 0
  let pendingConnectGeneration: number | null = null
  let lastExitGeneration: number | null = null
  let suppressAttentionEvents = false
  let storedCallbacks: Parameters<PtyTransport['connect']>[0]['callbacks'] = {}
  const inputBuffer =
    opts.bufferInputUntilConnect || opts.preconnectInput?.length
      ? createPtyPreconnectInputBuffer(opts.preconnectInput)
      : null

  const inputWriteQueue = createPtyInputWriteQueue({
    isWritable: (id) => !destroyed && connected && ptyId === id,
    write: (id, data, inputKind) => window.api.pty.write(id, data, inputKind),
    writeAccepted: (id, data, inputKind) => window.api.pty.writeAccepted(id, data, inputKind),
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
    onTitleChange,
    onBell,
    onAgentBecameIdle: (title, meta) => {
      if (!suppressAttentionEvents) {
        onAgentBecameIdle?.(title, meta)
      }
    },
    onAgentBecameWorking,
    onAgentExited,
    onAgentStatus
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
      inputBuffer?.clear()
    },
    onPtyExit
  })
  const bind = (id: string): void => {
    ptyId = id
    connected = true
    localMetadata.onBind(id)
    markTerminalProviderSessionLive(id)
  }
  const setCallbacks = (callbacks: typeof storedCallbacks): void => {
    storedCallbacks = callbacks
  }
  const dropPreconnectInput = (reason: string): void => {
    if (inputBuffer?.hasPendingInput()) {
      console.warn(
        `[pty-transport] dropped keys typed while the terminal was connecting: ${reason}`
      )
    }
    inputBuffer?.clear()
  }
  const flushPreconnectInput = async (): Promise<void> => {
    if (!inputBuffer?.isBuffering()) {
      return
    }
    const id = ptyId
    if (destroyed || !connected || !id) {
      // Why: a closed pane's keys have no owner; only a failed attach is worth reporting.
      if (destroyed) {
        inputBuffer.clear()
      } else {
        dropPreconnectInput('the terminal did not attach')
      }
      return
    }
    if (opts.releasePreconnectInput && !opts.releasePreconnectInput()) {
      dropPreconnectInput('startup work appeared before it attached')
      return
    }
    await inputBuffer.flush({
      isCurrent: () => !destroyed && connected && ptyId === id,
      sendInput: (data, inputKind, captureSequence) =>
        inputWriteQueue.enqueue(id, data, inputKind, captureSequence),
      sendInputImmediate: (data) => inputWriteQueue.enqueueQueryReply(id, data),
      ...(connectionId
        ? {}
        : {
            sendInputAccepted: (
              data: string,
              inputKind: TerminalInputKind,
              options?: { captureSequence?: number }
            ) => inputWriteQueue.enqueueAccepted(id, data, inputKind, options?.captureSequence)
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
        inputBuffer?.clear()
        throw error
      }
      if (lifecycleGeneration === attachGeneration) {
        void flushPreconnectInput()
      }
    },

    isHoldingInput: () => !destroyed && inputBuffer?.isBuffering() === true,

    abandonPreconnectInput() {
      dropPreconnectInput('its pending connection was abandoned')
    },

    disconnect() {
      advancePtyLifecycle()
      inputBuffer?.clear()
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
      inputBuffer?.clear()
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

    sendInput(data, inputKind, captureSequence) {
      if (!destroyed && inputKind === 'driving') {
        opts.onDrivingInputAttempt?.(ptyId)
      }
      if (!destroyed && inputBuffer?.isBuffering()) {
        return inputBuffer.enqueue(
          data,
          'ordinary',
          inputKind,
          opts.onPreconnectInput,
          captureSequence
        )
      }
      return !destroyed && connected && ptyId
        ? inputWriteQueue.enqueue(ptyId, data, inputKind, captureSequence)
        : false
    },

    sendInputImmediate(data) {
      if (!destroyed && inputBuffer?.isBuffering()) {
        return inputBuffer.enqueue(data, 'immediate', 'query-reply', opts.onPreconnectInput)
      }
      return !destroyed && connected && ptyId
        ? inputWriteQueue.enqueueQueryReply(ptyId, data)
        : false
    },

    ...(connectionId
      ? {}
      : {
          async sendInputAccepted(
            data: string,
            inputKind: TerminalInputKind,
            options
          ): Promise<boolean> {
            if (!destroyed && inputKind === 'driving') {
              opts.onDrivingInputAttempt?.(ptyId)
            }
            if (!destroyed && inputBuffer?.isBuffering()) {
              return inputBuffer.enqueueAccepted(data, inputKind, opts.onPreconnectInput, options)
            }
            if (destroyed || !connected || !ptyId) {
              return false
            }
            return inputWriteQueue.enqueueAccepted(ptyId, data, inputKind, options?.captureSequence)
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
