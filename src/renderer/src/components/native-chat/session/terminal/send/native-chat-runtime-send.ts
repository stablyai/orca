import {
  type NativeChatPtySubmissionOutcome,
  cancelNativeChatPtySends,
  enqueueNativeChatPtySend,
  waitForNativeChatPtyIdle
} from './native-chat-pty-send-queue'
import {
  sendNativeChatObservedWrites,
  type NativeChatObservedWrite
} from './native-chat-observed-send'
import { afterNativeChatPasteLands, readNativeChatInputLine } from './native-chat-paste-landed'
import { captureRuntimePtyPairing } from '@/runtime/hosted-terminals/identity/runtime-pty-pairing'
import { sendRuntimePtyInput } from '@/runtime/hosted-terminals/input/runtime-terminal-input-send'
import { sendRuntimePtyInputVerified } from '@/runtime/hosted-terminals/input/runtime-terminal-verified-input'
import type { AskAnswerKeyGroup } from '../../../../../../../shared/native-chat/input/questions/native-chat-ask-answer'
import {
  clearConfirmDurationMs,
  clearThenWrite,
  clearUnsubmittedAgentInput,
  type NativeChatSendOptions
} from './native-chat-input-clear'
import {
  NATIVE_CHAT_QUESTION_STEP_MS,
  NATIVE_CHAT_SUBMIT_DELAY_MS
} from '../../../../../../../shared/native-chat/input/questions/native-chat-answer-stepping'
import {
  buildNativeChatPasteBytes,
  NATIVE_CHAT_SUBMIT
} from '../../../../../../../shared/native-chat/input/composer/native-chat-paste-bytes'
import {
  AGENT_TUI_COMMAND_KEY_INTERVAL_MS,
  typeAgentTuiCommand
} from '../../../../../../../shared/agent-launch/startup/agent-tui-command-typing'
// Runtime send for native chat: clear any unsubmitted TUI line, write the framed
// body, then Enter as a SEPARATE delayed pty write. Kept apart from the pure
// byte builders in native-chat-send.ts so those stay IO-free and unit-testable.

/** Cancellation suppresses remaining scheduled writes and is safe after completion. */
export type NativeChatSendHandle = {
  cancel: (keepInput?: boolean) => void
  /** Time after which every scheduled write has fired and the handle can drop. */
  settleAfterMs: number
  /** Actual completion, which can outlive the nominal schedule if the renderer stalls. */
  settled?: Promise<void>
  outcome?: Promise<NativeChatPtySubmissionOutcome>
}

/** Serialize clear/body/delayed Enter per PTY; a CR sharing the paste write can be swallowed. */
export function sendNativeChatMessage(
  ptyId: string,
  text: string,
  options?: NativeChatSendOptions,
  images?: { writes: readonly string[]; mentions: string; captionDelayMs: number | null }
): NativeChatSendHandle {
  const pairing = options?.pairing ?? captureRuntimePtyPairing(ptyId)
  const captionDelay = images?.captionDelayMs ?? 0
  const includeText = images?.captionDelayMs !== null
  const expected = (images?.mentions ?? '') + text
  if (options?.observeWrites || options?.onDeliverySettled || pairing) {
    const writes: NativeChatObservedWrite[] =
      images?.writes.map((data) => ({ data, delayBeforeMs: 0 })) ?? []
    if (includeText) {
      writes.push({ data: buildNativeChatPasteBytes(text), delayBeforeMs: captionDelay })
    }
    writes.push({
      data: NATIVE_CHAT_SUBMIT,
      delayBeforeMs: NATIVE_CHAT_SUBMIT_DELAY_MS,
      afterPasteOf: expected
    })
    return sendNativeChatObservedWrites(ptyId, writes, { ...options, pairing })
  }
  return enqueueNativeChatPtySend(
    ptyId,
    captionDelay + NATIVE_CHAT_SUBMIT_DELAY_MS + clearConfirmDurationMs(options),
    (ctx) => {
      const { delay, markSubmitted, markWriteStarted } = ctx
      clearThenWrite(
        ptyId,
        options,
        ctx,
        () => {
          markWriteStarted()
          const lineWasEmpty = readNativeChatInputLine(options?.readInputLine) === ''
          for (const data of images?.writes ?? []) {
            sendRuntimePtyInput(ptyId, data, 'driving')
          }
          const writeText = (): void => {
            if (includeText) {
              sendRuntimePtyInput(ptyId, buildNativeChatPasteBytes(text), 'driving')
            }
            // Measure from the actual paste so renderer stalls cannot collapse the gap.
            delay(NATIVE_CHAT_SUBMIT_DELAY_MS, () =>
              afterNativeChatPasteLands({
                readInputLine: options?.readInputLine,
                lineWasEmpty,
                text: expected,
                delay,
                submit: () => {
                  sendRuntimePtyInput(ptyId, NATIVE_CHAT_SUBMIT, 'driving')
                  markSubmitted()
                }
              })
            )
          }
          if (captionDelay) {
            delay(captionDelay, writeText)
          } else {
            writeText()
          }
        },
        () => markSubmitted('not-submitted')
      )
    },
    {
      onCancelUnsubmitted: (beforeClear) => clearUnsubmittedAgentInput(ptyId, options, beforeClear)
    }
  )
}

export async function typeNativeChatCommand(
  ptyId: string,
  command: string,
  signal?: AbortSignal,
  pairing = captureRuntimePtyPairing(ptyId)
): Promise<boolean> {
  cancelNativeChatPtySends(ptyId)
  await waitForNativeChatPtyIdle(ptyId)
  const outcome = await typeAgentTuiCommand({
    command,
    signal,
    write: async (key) =>
      (await sendRuntimePtyInputVerified(ptyId, key, 'driving', undefined, pairing, () =>
        signal?.throwIfAborted()
      ))
        ? 'accepted'
        : 'rejected'
  })
  return outcome === 'accepted'
}

export function sendNativeChatTypedCommand(
  ptyId: string,
  command: string,
  /** A seeded draft's clear, confirmed like a message send's; the command's own Ctrl+U reaches one line. */
  options?: Pick<NativeChatSendOptions, 'clearInput' | 'readInputLine'>
): NativeChatSendHandle {
  const pairing = captureRuntimePtyPairing(ptyId)
  return enqueueNativeChatPtySend(
    ptyId,
    (command.length + 1) * AGENT_TUI_COMMAND_KEY_INTERVAL_MS + clearConfirmDurationMs(options),
    (ctx) => {
      const {
        beforeSend,
        markSubmitted,
        markWriteStarted,
        markSubmitDispatched,
        trackWrite,
        signal
      } = ctx
      let submitDispatched = false
      const finish = async (outcome: 'accepted' | 'rejected' | 'unknown'): Promise<void> => {
        if (!signal.aborted && outcome !== 'accepted' && !submitDispatched) {
          await clearUnsubmittedAgentInput(ptyId, { pairing }, beforeSend)
        }
        markSubmitted(
          outcome === 'accepted'
            ? 'submitted'
            : outcome === 'unknown'
              ? 'uncertain'
              : 'not-submitted'
        )
      }
      const write = (data: string, check: () => void) =>
        sendRuntimePtyInputVerified(
          ptyId,
          data,
          'driving',
          { admissionSignal: signal },
          pairing,
          check
        )
      const typeCommand = (): void => {
        const typing = typeAgentTuiCommand({
          command,
          signal,
          write: async (key) => {
            const dispatch = (): void => {
              beforeSend()
              markWriteStarted()
              if (key === NATIVE_CHAT_SUBMIT) {
                submitDispatched = true
                markSubmitDispatched()
              }
            }
            try {
              return (await write(key, dispatch)) ? 'accepted' : 'rejected'
            } catch {
              return submitDispatched ? 'unknown' : 'rejected'
            }
          }
        })
        void trackWrite(typing.then(finish, () => finish('rejected')))
      }
      if (options?.clearInput !== undefined && options.clearInput !== '') {
        clearThenWrite(ptyId, { ...options, pairing, writeClear: write }, ctx, typeCommand, () =>
          markSubmitted('not-submitted')
        )
      } else {
        typeCommand()
      }
    },
    {
      onCancelUnsubmitted: (beforeClear) =>
        clearUnsubmittedAgentInput(ptyId, { pairing }, beforeClear)
    }
  )
}

export function submitNativeChatPrompt(ptyId: string): void {
  sendRuntimePtyInput(ptyId, NATIVE_CHAT_SUBMIT, 'driving')
}

/** Space AskUserQuestion keystroke groups so the TUI selector applies each before the next. */
export function sendNativeChatAskAnswer(
  ptyId: string,
  groups: AskAnswerKeyGroup[],
  onSettled?: (delivered: boolean) => void
): NativeChatSendHandle {
  if (groups.length === 0) {
    return { cancel: () => {}, settleAfterMs: 0 }
  }
  return sendNativeChatObservedWrites(
    ptyId,
    groups.map((group, index) => ({
      data: 'raw' in group ? group.raw : buildNativeChatPasteBytes(group.text),
      delayBeforeMs: index === 0 ? 0 : NATIVE_CHAT_QUESTION_STEP_MS
    })),
    {
      pairing: captureRuntimePtyPairing(ptyId),
      clearInput: '',
      settleDelayMs: NATIVE_CHAT_SUBMIT_DELAY_MS,
      onDeliverySettled: onSettled
    }
  )
}
