import { createNonSecureContextUuid } from '../../../../../../../shared/identifiers/non-secure-context-uuid'
import { sendRuntimePtyInputVerified } from '@/runtime/hosted-terminals/input/runtime-terminal-verified-input'
import type { RuntimePtyPairing } from '@/runtime/hosted-terminals/identity/runtime-pty-pairing'
import { enqueueNativeChatPtySend } from './native-chat-pty-send-queue'
import {
  canSkipNativeChatClear,
  clearConfirmDurationMs,
  clearThenWrite,
  clearUnsubmittedAgentInput,
  type NativeChatSendOptions
} from './native-chat-input-clear'
import { afterNativeChatPasteLands, readNativeChatInputLine } from './native-chat-paste-landed'

/** `afterPasteOf`: hold this write (Enter) until the input line shows that pasted message. */
export type NativeChatObservedWrite = {
  data: string
  delayBeforeMs: number
  afterPasteOf?: string
}

type WriteResult = 'accepted' | 'refused' | 'unknown'

export function sendNativeChatObservedWrites(
  ptyId: string,
  writes: readonly NativeChatObservedWrite[],
  options: NativeChatSendOptions & {
    pairing: RuntimePtyPairing
    stopOnUnconfirmed?: boolean
    settleDelayMs?: number
  }
) {
  // Dismiss answer cards only after provider acknowledgment.
  const writeOptions = options.onDeliverySettled
    ? ({ requireWriteSettlement: true } as const)
    : undefined
  const remotePaste = options.pairing && writes.at(-1)?.afterPasteOf !== undefined
  const canOrder = !!remotePaste && !options.observeWrites && !options.onDeliverySettled
  return enqueueNativeChatPtySend(
    ptyId,
    writes.reduce((total, write) => total + write.delayBeforeMs, 0) +
      clearConfirmDurationMs(options) +
      (options.settleDelayMs ?? 0),
    ({
      isCancelled,
      beforeSend,
      after,
      delay,
      markSubmitted,
      markWriteStarted,
      markSubmitDispatched
    }) => {
      let acknowledged = true
      let lineWasEmpty = false
      const finish = (): void => {
        options.onDeliverySettled?.(acknowledged)
        markSubmitted(acknowledged ? 'submitted' : 'uncertain')
      }
      let refused = false
      const writeAt = async (index: number, previous?: string): Promise<void> => {
        if (isCancelled()) {
          return
        }
        const current = writes[index]
        const submit = current.afterPasteOf !== undefined
        const order = canOrder
          ? { id: createNonSecureContextUuid(), after: previous, delayMs: current.delayBeforeMs }
          : undefined
        let dispatchedAt: number | undefined
        const dispatched = order && !submit ? Promise.withResolvers<'ordered'>() : undefined
        const reply = sendRuntimePtyInputVerified(
          ptyId,
          current.data,
          'driving',
          order ? { chatWrite: order } : writeOptions,
          options.pairing,
          (ordered) => {
            beforeSend()
            if (refused) {
              throw new Error('Previous chat write refused')
            }
            markWriteStarted()
            dispatchedAt = Date.now()
            if (submit) {
              markSubmitDispatched(ordered ? order?.id : undefined)
            } else if (ordered) {
              dispatched?.resolve('ordered')
            }
          }
        ).then<WriteResult, WriteResult>(
          (accepted) => {
            refused ||= !accepted && dispatchedAt !== undefined
            return accepted ? 'accepted' : 'refused'
          },
          () => (dispatchedAt === undefined ? 'refused' : 'unknown')
        )
        // An ordered Enter receipt covers every predecessor. Legacy hosts require each receipt.
        const result = await (dispatched ? Promise.race([dispatched.promise, reply]) : reply)
        if (isCancelled()) {
          return
        }
        acknowledged &&= result !== 'unknown'
        if (result === 'refused' || (!acknowledged && options.stopOnUnconfirmed)) {
          options.onDeliverySettled?.(false)
          const definite =
            result === 'refused' &&
            (index === 0 || (remotePaste && refused) || (submit && dispatchedAt !== undefined))
          markSubmitted(definite ? 'not-submitted' : 'uncertain')
          return
        }
        const write = writes[index + 1]
        if (!write) {
          if (options.settleDelayMs) {
            delay(options.settleDelayMs, finish)
          } else {
            finish()
          }
          return
        }
        const send = (): void =>
          void writeAt(index + 1, result === 'ordered' ? order?.id : undefined)
        const whenReady = (): void =>
          write.afterPasteOf !== undefined
            ? afterNativeChatPasteLands({
                readInputLine: options.readInputLine,
                lineWasEmpty,
                text: write.afterPasteOf,
                delay,
                submit: send
              })
            : send()
        // Preserve the paste gap even when the receipt arrives early.
        const elapsed = remotePaste && dispatchedAt !== undefined ? Date.now() - dispatchedAt : 0
        const remaining = write.delayBeforeMs - Math.max(0, elapsed)
        if (remaining > 0) {
          delay(remaining, whenReady)
        } else {
          whenReady()
        }
      }
      clearThenWrite(
        ptyId,
        after ? { ...options, clearInput: '' } : options,
        delay,
        beforeSend,
        () => {
          lineWasEmpty = readNativeChatInputLine(options.readInputLine) === ''
          void writeAt(0, after)
        },
        () => markSubmitted('not-submitted')
      )
    },
    {
      canStartOrdered: canOrder ? () => canSkipNativeChatClear(options) : undefined,
      onCancelUnsubmitted: (beforeClear) => clearUnsubmittedAgentInput(ptyId, options, beforeClear)
    }
  )
}
