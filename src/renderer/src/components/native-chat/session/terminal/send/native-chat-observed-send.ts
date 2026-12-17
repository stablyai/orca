import { sendRuntimePtyInputVerified } from '@/runtime/hosted-terminals/input/runtime-terminal-verified-input'
import type { RuntimePtyPairing } from '@/runtime/hosted-terminals/identity/runtime-pty-pairing'
import { enqueueNativeChatPtySend } from './native-chat-pty-send-queue'
import {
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
  return enqueueNativeChatPtySend(
    ptyId,
    writes.reduce((total, write) => total + write.delayBeforeMs, 0) +
      clearConfirmDurationMs(options) +
      (options.settleDelayMs ?? 0),
    ({ isCancelled, delay, markSubmitted, markWriteStarted, markSubmitDispatched }) => {
      let acknowledged = true
      let lineWasEmpty = false
      const finish = (): void => {
        options.onDeliverySettled?.(acknowledged)
        markSubmitted(acknowledged ? 'submitted' : 'uncertain')
      }
      const dispatchBatch = async (index: number) => {
        const replies: Promise<WriteResult>[] = []
        let next = index
        let dispatchedAt: number | undefined
        do {
          if (isCancelled()) {
            return
          }
          const write = writes[next++]
          const followedByAttachment = remotePaste && writes[next]?.delayBeforeMs === 0
          const dispatched = followedByAttachment ? Promise.withResolvers<void>() : undefined
          let started = false
          const beforeSend = (): void => {
            if (isCancelled()) {
              throw new Error('Chat send cancelled')
            }
            started = true
            markWriteStarted()
            if (write.afterPasteOf !== undefined) {
              markSubmitDispatched()
            }
            dispatchedAt = Date.now()
            dispatched?.resolve()
          }
          if (!options.pairing) {
            beforeSend()
          }
          const reply = sendRuntimePtyInputVerified(
            ptyId,
            write.data,
            'driving',
            writeOptions,
            options.pairing,
            beforeSend
          ).then<WriteResult, WriteResult>(
            (accepted) => (accepted ? 'accepted' : 'refused'),
            () => (started ? 'unknown' : 'refused')
          )
          replies.push(reply)
          if (!dispatched) {
            break
          }
          // Keep separate paste frames in order without a round trip per attachment.
          await Promise.race([dispatched.promise, reply])
          if (!started) {
            break
          }
        } while (next < writes.length)

        return { results: await Promise.all(replies), next, dispatchedAt }
      }
      const writeAt = async (index: number): Promise<void> => {
        const batch = await dispatchBatch(index)
        if (!batch || isCancelled()) {
          return
        }
        const { results, next, dispatchedAt } = batch
        acknowledged &&= !results.includes('unknown')
        if (results.includes('refused') || (!acknowledged && options.stopOnUnconfirmed)) {
          options.onDeliverySettled?.(false)
          const refused = index === 0 && results.every((result) => result === 'refused')
          markSubmitted(refused ? 'not-submitted' : 'uncertain')
          return
        }
        const write = writes[next]
        if (!write) {
          if (options.settleDelayMs) {
            delay(options.settleDelayMs, finish)
          } else {
            finish()
          }
          return
        }
        const send = (): void => void writeAt(next)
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
        // Measure the remote paste gap from dispatch, while still requiring every receipt.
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
        options,
        delay,
        () => {
          lineWasEmpty = readNativeChatInputLine(options.readInputLine) === ''
          void writeAt(0)
        },
        () => markSubmitted('not-submitted')
      )
    },
    { onCancelUnsubmitted: () => clearUnsubmittedAgentInput(ptyId, options) }
  )
}
