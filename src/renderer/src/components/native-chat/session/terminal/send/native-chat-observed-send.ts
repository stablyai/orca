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
  const remotePaste = !!options.pairing && writes.at(-1)?.afterPasteOf !== undefined
  const pipeline = remotePaste && !options.observeWrites && !options.onDeliverySettled
  let lastAccepted: { index: number; id: string } | undefined
  const phase = (after?: string, delayMs = 0): TerminalChatWrite | undefined =>
    remotePaste ? { id: createNonSecureContextUuid(), after, delayMs } : undefined
  let host: { runtimeId: string | undefined; ordered: boolean } | undefined
  const select = (phase?: TerminalChatWrite) => (status: RuntimeStatus | null) => {
    const runtimeId = status?.runtimeId
    const ordered =
      remotePaste &&
      !!runtimeId &&
      status.capabilities?.includes(TERMINAL_CHAT_WRITE_CAPABILITY) === true
    // A relayed WSL retry must not downgrade a phase or move it to another runtime.
    host ??= { runtimeId, ordered }
    if (host.runtimeId !== runtimeId || host.ordered !== ordered) {
      throw runtimeEnvironmentPairingChangedError()
    }
    return ordered ? phase : undefined
  }
  const writeInput = (
    bytes: string,
    check: () => void,
    phase?: TerminalChatWrite,
    admissionSignal?: AbortSignal
  ) =>
    sendRuntimePtyInputVerified(
      ptyId,
      bytes,
      'driving',
      { requireWriteSettlement: true, chatWriteForStatus: select(phase), admissionSignal },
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
        markInputAccepted,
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
        const order = phase(previous, current.delayBeforeMs)
        let dispatchedAt: number | undefined
        const dispatched = pipeline && !submit ? Promise.withResolvers<'ordered'>() : undefined
        const reply = trackWrite(
          writeInput(
            current.data,
            () => {
              beforeSend()
              if (failed) {
                throw new Error('Previous chat write unconfirmed')
              }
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
            },
            order,
            signal
          ).then<WriteResult, WriteResult>(
            (accepted) => {
              if (accepted) {
                if (!submit) {
                  markInputAccepted()
                  // Replies can arrive out of order. Cleanup follows the latest accepted body.
                  if (host?.ordered && order && index > (lastAccepted?.index ?? -1)) {
                    lastAccepted = { index, id: order.id }
                  }
                }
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
        // Only a pipelined write has a host timer enforcing the gap from acceptance.
        const elapsed =
          result === 'ordered' && dispatchedAt !== undefined ? Date.now() - dispatchedAt : 0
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
          writeClear: async (bytes, check) => {
            const clear = phase(previous)
            const accepted = await writeInput(bytes, check, clear, signal)
            if (accepted && host?.ordered) {
              previous = clear?.id
            }
            return accepted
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
      ordered: pipeline,
      onCancelUnsubmitted: (beforeClear) =>
        clearUnsubmittedAgentInput(
          ptyId,
          {
            ...options,
            writeClear: (bytes, check) => writeInput(bytes, check, phase(lastAccepted?.id))
          },
          beforeClear
        )
    }
  )
}
