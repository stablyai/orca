import {
  type NativeChatPtySubmissionOutcome,
  cancelNativeChatPtySends,
  enqueueNativeChatPtySend,
  waitForNativeChatPtyIdle
} from './native-chat-pty-send-queue'
import { notifyTerminalInputNotSent } from '@/components/terminal-pane/input/terminal-input-not-sent-notice'
import { AGENT_TUI_CLEAR_INPUT_MAX } from '#shared/agent-launch/startup/agent-tui-input-clear'
import { isRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { sendNativeChatObservedWrites } from './native-chat-observed-send'
import { afterNativeChatPasteLands, readNativeChatInputLine } from './native-chat-paste-landed'
import { sendRuntimePtyInput } from '@/runtime/hosted-terminals/input/runtime-terminal-input-send'
import { sendRuntimePtyInputVerified } from '@/runtime/hosted-terminals/input/runtime-terminal-verified-input'
import { isRuntimeRequestUnsent } from '@/runtime/rpc/calls/runtime-rpc-result'
import { readRuntimePtySubmitInput } from '@/runtime/hosted-terminals/input/runtime-terminal-submit-input'
import type { RemotePtyOwner } from '@/runtime/hosted-terminals/streams/runtime-terminal-data-subscription'
import type { AskAnswerKeyGroup } from '#shared/native-chat/input/questions/native-chat-ask-answer'
import {
  clearConfirmDurationMs,
  clearThenWrite,
  clearUnsubmittedAgentInput,
  type NativeChatSendOptions
} from './native-chat-input-clear'
import {
  NATIVE_CHAT_QUESTION_STEP_MS,
  NATIVE_CHAT_SUBMIT_DELAY_MS
} from '#shared/native-chat/input/questions/native-chat-answer-stepping'
import {
  buildNativeChatPasteBytes,
  NATIVE_CHAT_SUBMIT
} from '#shared/native-chat/input/composer/native-chat-paste-bytes'
import {
  AGENT_TUI_COMMAND_KEY_INTERVAL_MS,
  typeAgentTuiCommand
} from '#shared/agent-launch/startup/agent-tui-command-typing'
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
  enterSent?: () => boolean
}

function usesBackendChatDelivery(ptyId: string): boolean {
  return (
    typeof window !== 'undefined' &&
    !!window.api?.pty?.onReconnected &&
    !isRemoteRuntimePtyId(ptyId)
  )
}

export function backendChatDelivery(ptyId: string, hasFailureFeedback?: () => boolean) {
  if (!usesBackendChatDelivery(ptyId)) {
    return undefined
  }
  return {
    stopOnUnconfirmed: true,
    onDeliverySettled(ok: boolean) {
      if (!ok && !hasFailureFeedback?.()) {
        notifyTerminalInputNotSent(ptyId)
      }
    }
  }
}

/** Serialize clear/body/delayed Enter per PTY; a CR sharing the paste write can be swallowed. */
export function sendNativeChatMessage(
  ptyId: string,
  text: string,
  options: NativeChatSendOptions | undefined = backendChatDelivery(ptyId)
): NativeChatSendHandle {
  if (
    options?.onWriteRejected ||
    options?.onDeliverySettled ||
    options?.owner ||
    options?.onSubmit
  ) {
    // Session option commands report their own failure from the submission outcome.
    const delivery =
      options.onWriteRejected && !options.onDeliverySettled && !options.owner
        ? backendChatDelivery(ptyId, () => true)
        : undefined
    return sendNativeChatObservedWrites(
      ptyId,
      [
        { data: buildNativeChatPasteBytes(text), delayBeforeMs: 0 },
        {
          data: NATIVE_CHAT_SUBMIT,
          delayBeforeMs: NATIVE_CHAT_SUBMIT_DELAY_MS,
          afterPasteOf: text
        }
      ],
      delivery ? { ...options, ...delivery } : options
    )
  }
  return enqueueNativeChatPtySend(
    ptyId,
    NATIVE_CHAT_SUBMIT_DELAY_MS + clearConfirmDurationMs(options),
    ({ isCancelled, delay, markSubmitted, markWriteStarted }) => {
      if (isCancelled()) {
        return
      }
      clearThenWrite(
        ptyId,
        options,
        delay,
        () => {
          if (isCancelled()) {
            return
          }
          markWriteStarted()
          const lineWasEmpty = readNativeChatInputLine(options?.readInputLine) === ''
          const submitInput = readRuntimePtySubmitInput(ptyId)
          sendRuntimePtyInput(ptyId, buildNativeChatPasteBytes(text), 'driving')
          // Measure the Enter delay from the actual body write so renderer stalls cannot collapse the gap.
          delay(NATIVE_CHAT_SUBMIT_DELAY_MS, () =>
            afterNativeChatPasteLands({
              readInputLine: options?.readInputLine,
              lineWasEmpty,
              text,
              delay,
              submit: () =>
                void submitInput.then((input) => {
                  if (!isCancelled()) {
                    sendRuntimePtyInput(ptyId, input, 'driving')
                    markSubmitted()
                  }
                })
            })
          )
        },
        () => markSubmitted('not-submitted'),
        isCancelled
      )
    },
    {
      onCancelUnsubmitted: () => clearUnsubmittedAgentInput(ptyId, options)
    }
  )
}

export async function typeNativeChatCommand(
  ptyId: string,
  command: string,
  signal?: AbortSignal,
  owner?: RemotePtyOwner
): Promise<boolean> {
  cancelNativeChatPtySends(ptyId)
  await waitForNativeChatPtyIdle(ptyId)
  const requireWriteSettlement = !owner && usesBackendChatDelivery(ptyId) ? true : undefined
  const outcome = await typeAgentTuiCommand({
    command,
    signal,
    write: async (key) =>
      (await sendRuntimePtyInputVerified(ptyId, key, 'driving', {
        owner,
        requireWriteSettlement,
        isCancelled: () => signal?.aborted === true
      }))
        ? 'accepted'
        : 'rejected'
  })
  return outcome === 'accepted'
}

export function sendNativeChatTypedCommand(
  ptyId: string,
  command: string,
  /** A seeded draft's clear, confirmed like a message send's; the command's own Ctrl+U reaches one line. */
  options:
    | Pick<
        NativeChatSendOptions,
        'clearInput' | 'readInputLine' | 'onDeliverySettled' | 'stopOnUnconfirmed'
      >
    | undefined = backendChatDelivery(ptyId)
): NativeChatSendHandle {
  const controller = new AbortController()
  return enqueueNativeChatPtySend(
    ptyId,
    (command.length + 1) * AGENT_TUI_COMMAND_KEY_INTERVAL_MS + clearConfirmDurationMs(options),
    ({ isCancelled, delay, markSubmitted, markWriteStarted, markEnterSent }) => {
      let enterAdmitted = false
      const finish = (outcome: 'accepted' | 'rejected' | 'unknown'): void => {
        if (!isCancelled() && outcome !== 'accepted') {
          if (options?.onDeliverySettled) {
            // A lost Enter reply may mean the agent already owns the next line.
            if (outcome === 'rejected') {
              void sendRuntimePtyInputVerified(ptyId, AGENT_TUI_CLEAR_INPUT_MAX, 'driving', {
                requireWriteSettlement: true
              }).catch(() => false)
            }
            options.onDeliverySettled(false)
          } else {
            clearUnsubmittedAgentInput(ptyId)
          }
        }
        markSubmitted(
          outcome === 'accepted'
            ? 'submitted'
            : outcome === 'unknown'
              ? 'uncertain'
              : 'not-submitted'
        )
      }
      const typeCommand = (): void => {
        void typeAgentTuiCommand({
          command,
          signal: controller.signal,
          write: async (key) => {
            if (isCancelled()) {
              return 'rejected'
            }
            const onAdmitted = (): void => {
              if (key === '\r') {
                enterAdmitted = true
                markWriteStarted()
                markEnterSent()
              }
            }
            return (await sendRuntimePtyInputVerified(ptyId, key, 'driving', {
              isCancelled,
              onAdmitted,
              requireWriteSettlement: options?.onDeliverySettled ? true : undefined
            }))
              ? 'accepted'
              : 'rejected'
          }
        })
          // A lost acknowledgment of Enter may hide a command the agent ran.
          .then(finish, (error: unknown) =>
            finish(enterAdmitted && !isRuntimeRequestUnsent(error) ? 'unknown' : 'rejected')
          )
      }
      if (options?.clearInput !== undefined && options.clearInput !== '') {
        clearThenWrite(
          ptyId,
          options,
          delay,
          typeCommand,
          () => markSubmitted('not-submitted'),
          isCancelled
        )
      } else {
        typeCommand()
      }
    },
    {
      onCancelUnsubmitted: () => {
        controller.abort()
        clearUnsubmittedAgentInput(ptyId)
      }
    }
  )
}

export function submitNativeChatPrompt(ptyId: string): void {
  void readRuntimePtySubmitInput(ptyId).then((input) => {
    if (!globalThis.window?.api?.pty?.refuseLineSuffix?.(ptyId, '', 'submit')) {
      sendRuntimePtyInput(ptyId, input, 'driving')
    }
  })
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
      clearInput: '',
      stopOnUnconfirmed: !!onSettled,
      settleDelayMs: NATIVE_CHAT_SUBMIT_DELAY_MS,
      onDeliverySettled: onSettled
    }
  )
}
