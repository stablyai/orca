import type { TerminalInputKind } from '../../../../../../shared/terminal/input/terminal-input-kind'
import type { PtyInputWriteQueue } from '../input/pty-input-write-queue-contract'
import type { PtyPreconnectInputBuffer } from '../input/pty-preconnect-input-buffer'
import type { IpcPtyTransportOptions, PtyTransport } from '../pty-transport-types'

type IpcPtyInputMethodDeps = {
  readonly opts: IpcPtyTransportOptions
  readonly inputWriteQueue: PtyInputWriteQueue
  readonly preconnectInputBuffer: PtyPreconnectInputBuffer | null
  readonly isDestroyed: () => boolean
  readonly isConnected: () => boolean
  readonly getPtyId: () => string | null
}

type IpcPtyInputMethods = Pick<
  PtyTransport,
  'sendInput' | 'sendInputImmediate' | 'sendInputAccepted' | 'sendInputBatchAccepted'
>

export function createIpcPtyInputMethods(deps: IpcPtyInputMethodDeps): IpcPtyInputMethods {
  const { opts, inputWriteQueue, preconnectInputBuffer, isDestroyed, isConnected, getPtyId } = deps

  const sendInput: PtyTransport['sendInput'] = (data, inputKind) => {
    const ptyId = getPtyId()
    if (!isDestroyed() && inputKind === 'driving') {
      opts.onDrivingInputAttempt?.(ptyId)
    }
    if (!isDestroyed() && preconnectInputBuffer?.isBuffering()) {
      return preconnectInputBuffer.enqueue(data, 'ordinary', inputKind, opts.onPreconnectInput)
    }
    return !isDestroyed() && isConnected() && ptyId
      ? inputWriteQueue.enqueue(ptyId, data, inputKind)
      : false
  }

  const sendInputImmediate: PtyTransport['sendInputImmediate'] = (data) => {
    const ptyId = getPtyId()
    if (!isDestroyed() && preconnectInputBuffer?.isBuffering()) {
      return preconnectInputBuffer.enqueue(data, 'immediate', 'query-reply', opts.onPreconnectInput)
    }
    return !isDestroyed() && isConnected() && ptyId
      ? inputWriteQueue.enqueueQueryReply(ptyId, data)
      : false
  }

  if (opts.connectionId) {
    return { sendInput, sendInputImmediate }
  }

  return {
    sendInput,
    sendInputImmediate,
    async sendInputAccepted(data: string, inputKind: TerminalInputKind): Promise<boolean> {
      const ptyId = getPtyId()
      if (!isDestroyed() && inputKind === 'driving') {
        opts.onDrivingInputAttempt?.(ptyId)
      }
      if (!isDestroyed() && preconnectInputBuffer?.isBuffering()) {
        return preconnectInputBuffer.enqueueAccepted(data, inputKind, opts.onPreconnectInput)
      }
      if (isDestroyed() || !isConnected() || !ptyId) {
        return false
      }
      return inputWriteQueue.enqueueAccepted(ptyId, data, inputKind)
    },
    async sendInputBatchAccepted(
      chunks: readonly string[],
      inputKind: TerminalInputKind
    ): Promise<boolean> {
      const ptyId = getPtyId()
      if (!isDestroyed() && inputKind === 'driving') {
        opts.onDrivingInputAttempt?.(ptyId)
      }
      if (!isDestroyed() && preconnectInputBuffer?.isBuffering()) {
        for (const chunk of chunks) {
          if (
            !(await preconnectInputBuffer.enqueueAccepted(chunk, inputKind, opts.onPreconnectInput))
          ) {
            return false
          }
        }
        return true
      }
      if (isDestroyed() || !isConnected() || !ptyId || !inputWriteQueue.enqueueBatchAccepted) {
        return false
      }
      return inputWriteQueue.enqueueBatchAccepted(ptyId, chunks, inputKind)
    }
  }
}
