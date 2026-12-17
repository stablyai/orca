import {
  TERMINAL_CHAT_WRITE_CAPABILITY,
  type TerminalChatWrite
} from '../../../../../../../shared/terminal/input/terminal-ordered-input'
import type { RuntimeStatus } from '../../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { runtimeEnvironmentPairingChangedError } from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'
import { createNonSecureContextUuid } from '../../../../../../../shared/identifiers/non-secure-context-uuid'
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
    settleDelayMs?: number
  }
) {
  // Dismiss answer cards only after provider acknowledgment.
  const writeOptions = options.onDeliverySettled
    ? ({ requireWriteSettlement: true } as const)
    : undefined
  const remotePaste = options.pairing && writes.at(-1)?.afterPasteOf !== undefined
  const canOrder = !!remotePaste && !options.observeWrites && !options.onDeliverySettled
  let host: { runtimeId: string | undefined; ordered: boolean } | undefined
  const select = (phase?: TerminalChatWrite) => (status: RuntimeStatus | null) => {
    const runtimeId = status?.runtimeId
    const ordered =
      canOrder &&
      !!runtimeId &&
      status.capabilities?.includes(TERMINAL_CHAT_WRITE_CAPABILITY) === true
    // A relayed WSL retry must not downgrade a phase or move it to another runtime.
    host ??= { runtimeId, ordered }
    if (host.runtimeId !== runtimeId || host.ordered !== ordered) {
      throw runtimeEnvironmentPairingChangedError()
    }
    return ordered ? phase : undefined
  }
  const clear = (
    bytes: string,
    check: () => void,
    phase?: TerminalChatWrite,
    admissionSignal?: AbortSignal
  ) =>
    sendRuntimePtyInputVerified(
      ptyId,
      bytes,
      'driving',
      { chatWriteForStatus: select(phase), admissionSignal },
      options.pairing,
      check
    )

  return enqueueNativeChatPtySend(
    ptyId,
    writes.reduce((total, write) => total + write.delayBeforeMs, 0) +
      clearConfirmDurationMs(options) +
      (options.settleDelayMs ?? 0),
    (ctx) => {
      const {
        signal,
        beforeSend,
        trackWrite,
        after,
        delay,
        markSubmitted,
        markWriteStarted,
        markSubmitDispatched
      } = ctx
      if (after) {
        host = { runtimeId: after.runtimeId, ordered: true }
      }
      let previous = after?.id
      let lineWasEmpty = false
      let failed: 'refused' | 'unknown' | undefined
      const finish = (): void => {
        if (!signal.aborted) {
          options.onDeliverySettled?.(true)
        }
        markSubmitted()
      }
      const writeAt = async (index: number): Promise<void> => {
        if (signal.aborted) {
          return
        }
        const current = writes[index]
        const submit = current.afterPasteOf !== undefined
        const order = canOrder
          ? { id: createNonSecureContextUuid(), after: previous, delayMs: current.delayBeforeMs }
          : undefined
        let dispatchedAt: number | undefined
        const dispatched = order && !submit ? Promise.withResolvers<'ordered'>() : undefined
        const reply = trackWrite(
          sendRuntimePtyInputVerified(
            ptyId,
            current.data,
            'driving',
            options.pairing
              ? { ...writeOptions, chatWriteForStatus: select(order), admissionSignal: signal }
              : writeOptions,
            options.pairing,
            () => {
              beforeSend()
              if (failed) {
                throw new Error('Previous chat write unconfirmed')
              }
              markWriteStarted()
              dispatchedAt = Date.now()
              if (host?.ordered && host.runtimeId && order) {
                previous = order.id
                if (submit) {
                  markSubmitDispatched({ id: order.id, runtimeId: host.runtimeId })
                } else {
                  dispatched?.resolve('ordered')
                }
              } else if (submit) {
                markSubmitDispatched()
              }
            }
          )
        ).then<WriteResult, WriteResult>(
          (accepted) => {
            if (accepted) {
              return 'accepted'
            }
            failed = 'refused'
            return failed
          },
          () => {
            failed ??= dispatchedAt === undefined ? 'refused' : 'unknown'
            return failed
          }
        )
        // An ordered Enter receipt covers every predecessor. Legacy hosts require each receipt.
        const result = await (dispatched ? Promise.race([dispatched.promise, reply]) : reply)
        if (signal.aborted && (!submit || dispatchedAt === undefined)) {
          return
        }
        if (result === 'refused' || result === 'unknown') {
          if (!signal.aborted) {
            options.onDeliverySettled?.(false)
          }
          const definite =
            result === 'refused' &&
            (index === 0 || dispatchedAt !== undefined || previous !== undefined)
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
        const send = (): void => void writeAt(index + 1)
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
        {
          ...options,
          writeClear: (bytes, check) => {
            const phase = previous
              ? { id: createNonSecureContextUuid(), after: previous, delayMs: 0 }
              : undefined
            if (phase) {
              previous = phase.id
            }
            return clear(bytes, check, phase, signal)
          }
        },
        ctx,
        () => {
          lineWasEmpty = readNativeChatInputLine(options.readInputLine) === ''
          void writeAt(0)
        },
        () => markSubmitted('not-submitted')
      )
    },
    {
      ordered: canOrder,
      onCancelUnsubmitted: (beforeClear) =>
        clearUnsubmittedAgentInput(ptyId, { ...options, writeClear: clear }, beforeClear)
    }
  )
}
