import { sendRuntimePtyInputVerified } from '@/runtime/hosted-terminals/input/runtime-terminal-verified-input'
import { readRuntimePtySubmitInput } from '@/runtime/hosted-terminals/input/runtime-terminal-submit-input'
import { isRuntimeRequestUnsent } from '@/runtime/rpc/calls/runtime-rpc-result'
import { enqueueNativeChatPtySend } from './native-chat-pty-send-queue'
import {
  clearConfirmDurationMs,
  clearThenWrite,
  clearUnsubmittedAgentInput,
  type NativeChatSendOptions
} from './native-chat-input-clear'
import { afterNativeChatPasteLands, readNativeChatInputLine } from './native-chat-paste-landed'

/** `afterPasteOf`: this write submits that pasted message. It waits until the input line shows the
 *  message, then sends the agent's own submit key in place of Enter. */
export type NativeChatObservedWrite = {
  data: string
  delayBeforeMs: number
  afterPasteOf?: string
}

export function sendNativeChatObservedWrites(
  ptyId: string,
  writes: readonly NativeChatObservedWrite[],
  options: NativeChatSendOptions & { stopOnUnconfirmed?: boolean; settleDelayMs?: number }
) {
  // Dismiss answer cards only after provider acknowledgment.
  const writeOptions = {
    owner: options.owner,
    requireWriteSettlement: options.onDeliverySettled ? (true as const) : undefined
  }
  return enqueueNativeChatPtySend(
    ptyId,
    writes.reduce((total, write) => total + write.delayBeforeMs, 0) +
      clearConfirmDurationMs(options) +
      (options.settleDelayMs ?? 0),
    ({ isCancelled, cutOffByDialog, delay, markSubmitted, markWriteStarted, markEnterSent }) => {
      let reportedUnconfirmed = false
      let acknowledged = true
      let lineWasEmpty = false
      const submitInput = writes.some((write) => write.afterPasteOf !== undefined)
        ? readRuntimePtySubmitInput(ptyId, options.owner)
        : null
      const whenReady = (write: NativeChatObservedWrite, send: () => void): void =>
        write.afterPasteOf !== undefined
          ? afterNativeChatPasteLands({
              readInputLine: options.readInputLine,
              lineWasEmpty,
              text: write.afterPasteOf,
              delay,
              submit: send
            })
          : send()
      const writeAt = (index: number): void => {
        if (isCancelled()) {
          return
        }
        const write = writes[index]
        if (!write) {
          const finish = (): void => {
            options.onDeliverySettled?.(acknowledged)
            markSubmitted(acknowledged ? 'submitted' : 'uncertain')
          }
          if (options.settleDelayMs) {
            delay(options.settleDelayMs, finish)
          } else {
            finish()
          }
          return
        }
        const send = async (): Promise<void> => {
          const data = write.afterPasteOf === undefined ? write.data : await submitInput
          if (data === null || isCancelled()) {
            return
          }
          const stopRefused = (): void => {
            options.onWriteRejected?.()
            options.onDeliverySettled?.(false)
            markSubmitted(index === 0 ? 'not-submitted' : 'uncertain')
          }
          let enterSent = false
          markWriteStarted()
          void sendRuntimePtyInputVerified(ptyId, data, 'driving', {
            ...writeOptions,
            isCancelled,
            onAdmitted:
              write.afterPasteOf !== undefined
                ? () => {
                    enterSent = true
                    markEnterSent()
                    options.onSubmit?.()
                  }
                : undefined
          })
            .then((accepted) => {
              if (isCancelled()) {
                // A card stopped this send with its Enter out; only a refusal proves it never arrived.
                if (cutOffByDialog() && enterSent && !accepted) {
                  options.onWriteRejected?.()
                }
                return
              }
              if (!accepted) {
                stopRefused()
                return
              }
              writeAt(index + 1)
            })
            // Lost acknowledgments must not replay bytes; submit the possibly delivered body as on the unobserved path.
            .catch((error: unknown) => {
              if (isCancelled()) {
                if (cutOffByDialog() && enterSent && isRuntimeRequestUnsent(error)) {
                  options.onWriteRejected?.()
                }
                return
              }
              if (isRuntimeRequestUnsent(error)) {
                stopRefused()
                return
              }
              acknowledged = false
              if (!reportedUnconfirmed) {
                reportedUnconfirmed = true
                options.onWriteUnconfirmed?.()
              }
              if (options.stopOnUnconfirmed) {
                options.onDeliverySettled?.(false)
                markSubmitted('uncertain')
                return
              }
              writeAt(index + 1)
            })
        }
        if (write.delayBeforeMs > 0) {
          delay(write.delayBeforeMs, () => whenReady(write, send))
        } else {
          whenReady(write, send)
        }
      }
      clearThenWrite(
        ptyId,
        options,
        delay,
        () => {
          lineWasEmpty = readNativeChatInputLine(options.readInputLine) === ''
          writeAt(0)
        },
        () => markSubmitted('not-submitted'),
        isCancelled
      )
    },
    {
      onCancelUnsubmitted: () => clearUnsubmittedAgentInput(ptyId, options),
      // A session command cancelled the queued send: nothing was submitted, as with a refused write.
      onPreempted: options.onWriteRejected,
      onPreemptedUncertain: options.onWriteUnconfirmed
    }
  )
}
