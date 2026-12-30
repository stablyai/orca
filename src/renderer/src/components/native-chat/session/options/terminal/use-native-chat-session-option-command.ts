import { useCallback, useEffect, useRef, useState } from 'react'
import type { AgentType } from '../../../../../../../shared/agent-status/contracts/agent-status-types'
import { emitNativeChatMessageSent } from '@/lib/agent-session/telemetry/native-chat-telemetry'
import {
  captureRemotePtyOwner,
  type RemotePtyOwner
} from '@/runtime/hosted-terminals/streams/runtime-terminal-data-subscription'
import {
  nativeChatComposerTargetIsRemote,
  type NativeChatResolvedTarget
} from '../../../composer/submit/native-chat-composer-target'
import {
  sendNativeChatMessage,
  typeNativeChatCommand
} from '../../terminal/send/native-chat-runtime-send'
import {
  parseUnsentTerminalInput,
  readUnsentTerminalInput
} from '#shared/agent-session/view/unsent-terminal-input'
import {
  readTerminalInputOnHost,
  saveTerminalLine,
  type HeldTerminalDraft
} from '../../terminal/send/unsent-terminal-line'
import { readNativeChatInputLine } from '../../terminal/send/native-chat-paste-landed'
import { resolveNativeChatInputLineSend } from '../../../drafts/native-chat-launch-draft-send'
import {
  cancelNativeChatPtySends,
  waitForNativeChatPtyIdle
} from '../../terminal/send/native-chat-pty-send-queue'
import {
  createClaudeModelSwitchConfirmationObserver,
  type ClaudeModelSwitchConfirmationObserver
} from './claude-model-switch-confirmation'
import type { NativeChatSessionOptionDispatchCommand } from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-dispatch'
import { SessionOptionApplyError } from '#shared/native-chat/input/session-options/native-chat-session-option-apply-failure'
import type { ReadTerminalDraft } from '@/components/terminal-pane/chat/terminal-composer-draft-read'
import { translate } from '@/i18n/i18n'

const OUTPUT_LOST = Symbol('terminal output lost')
/** Long enough for a remote terminal to redraw after the previous command. */
const INPUT_LINE_EMPTY_WAIT_MS = 1500
const INPUT_LINE_POLL_MS = 100

export function useNativeChatSessionOptionCommand(args: {
  agent: AgentType
  disabled: boolean
  onSlashCommand?: (command: string) => void
  onSubmitted?: () => void
  resolveTarget: () => NativeChatResolvedTarget | null
  /** The user's text on the agent's input line: '' when empty, null when unreadable. */
  readTerminalDraft?: ReadTerminalDraft
  paneKey: string
  /** What the composer already took from that line. */
  heldDraft?: HeldTerminalDraft
}): { dispatch: NativeChatSessionOptionDispatchCommand; isDispatching: boolean } {
  const { agent, disabled, onSlashCommand, onSubmitted, readTerminalDraft, resolveTarget } = args
  const { paneKey, heldDraft } = args
  const mountedRef = useRef(true)
  const activeObserversRef = useRef(new Set<ClaudeModelSwitchConfirmationObserver>())
  const activeSendsRef = useRef(new Set<AbortController>())
  // Block composer sends until option-command writes and confirmation finish to prevent interleaved PTY input.
  const [isDispatching, setIsDispatching] = useState(false)

  useEffect(() => {
    mountedRef.current = true
    const observers = activeObserversRef.current
    const sends = activeSendsRef.current
    return () => {
      mountedRef.current = false
      for (const send of sends) {
        send.abort()
      }
      sends.clear()
      for (const observer of observers) {
        observer.dispose()
      }
      observers.clear()
    }
  }, [])

  const dispatch = useCallback<NativeChatSessionOptionDispatchCommand>(
    async (command, options) => {
      const target = resolveTarget()
      if (!target || disabled) {
        throw new Error(
          translate(
            'components.native-chat.sessionOption.noLiveTerminal',
            'No live terminal is available.'
          )
        )
      }
      const sendController = new AbortController()
      const owner = captureRemotePtyOwner(target.ptyId, () => {
        // Cancellation can race the compatibility check before terminal.send.
        if (sendController.signal.aborted) {
          throw commandRejected()
        }
      })
      onSubmitted?.()
      activeSendsRef.current.add(sendController)
      setIsDispatching(true)
      let observer: ClaudeModelSwitchConfirmationObserver | null = null
      try {
        // Drain delayed chat Enter/Ctrl+U before observing so they cannot answer the model dialog or hide confirmation markers.
        cancelNativeChatPtySends(target.ptyId)
        await waitForNativeChatPtyIdle(target.ptyId)
        if (!mountedRef.current || sendController.signal.aborted) {
          throw new Error(
            translate(
              'components.native-chat.sessionOption.commandCanceled',
              'Chat UI command was canceled because the composer closed.'
            )
          )
        }
        if (options?.keepUnsentText) {
          await assertNoUnsentTerminalText(
            readTerminalDraft,
            sendController.signal,
            options.optionId
          )
        }
        const detectClaudeConfirmation =
          options?.detectAgentInteraction === 'claude-model-switch-confirmation'
        if (detectClaudeConfirmation) {
          observer = createClaudeModelSwitchConfirmationObserver({
            ptyId: target.ptyId,
            owner,
            onUnavailable: () => sendController.abort(OUTPUT_LOST),
            expectedModelLabel: options?.expectedChoiceLabel ?? null
          })
          activeObserversRef.current.add(observer)
          const ready = await observer.ready
          if (!mountedRef.current) {
            throw new Error(
              translate(
                'components.native-chat.sessionOption.commandCanceled',
                'Chat UI command was canceled because the composer closed.'
              )
            )
          }
          if (!ready || sendController.signal.aborted) {
            throw commandRejected()
          }
        }
        await keepTerminalLine(target.ptyId, paneKey, heldDraft, readTerminalDraft)
        if (sendController.signal.aborted) {
          throw commandRejected()
        }
        const accepted =
          agent === 'codex'
            ? await typeNativeChatCommand(target.ptyId, command, sendController.signal, owner)
            : await sendNativeChatCommandAsMessage(
                target.ptyId,
                command,
                sendController.signal,
                readTerminalDraft,
                owner,
                observer?.arm
              )
        if (!accepted) {
          throw commandRejected()
        }
        // Start detection after acceptance so remote send latency cannot consume the response window.
        observer?.startDetection()
        onSlashCommand?.(command.trim())
        emitNativeChatMessageSent({
          agent,
          runtime: nativeChatComposerTargetIsRemote(target.ptyId) ? 'remote' : 'local'
        })
        const outcome = observer ? await observer.result : undefined
        return { outcome }
      } finally {
        sendController.abort()
        activeSendsRef.current.delete(sendController)
        setIsDispatching(activeSendsRef.current.size > 0)
        if (observer) {
          activeObserversRef.current.delete(observer)
          observer.dispose()
        }
      }
    },
    [
      agent,
      disabled,
      heldDraft,
      onSlashCommand,
      onSubmitted,
      paneKey,
      readTerminalDraft,
      resolveTarget
    ]
  )

  return { dispatch, isDispatching }
}

/** The command starts by clearing the agent's input line, so an unreadable line is refused too. */
async function assertNoUnsentTerminalText(
  readTerminalDraft: ReadTerminalDraft | undefined,
  signal: AbortSignal,
  optionId: string | undefined
): Promise<void> {
  const deadline = Date.now() + INPUT_LINE_EMPTY_WAIT_MS
  for (;;) {
    if (signal.aborted) {
      throw commandRejected()
    }
    const text = readNativeChatInputLine(() => readTerminalDraft?.({ detectEmptyFrame: true }))
    if (text === '') {
      return
    }
    if (Date.now() >= deadline) {
      if (optionId !== 'effort') {
        throw commandRejected()
      }
      throw new SessionOptionApplyError(
        text === null ? 'unreadableTerminalInput' : 'unsentTerminalText'
      )
    }
    await new Promise((resolve) => setTimeout(resolve, INPUT_LINE_POLL_MS))
  }
}

/** The command clears the agent's input line as a message does. A pick asks nothing, so it is
 *  refused over a picture, a paste or a line nobody can read, and saves words first. */
async function keepTerminalLine(
  ptyId: string,
  paneKey: string,
  heldDraft: HeldTerminalDraft,
  readTerminalDraft: ReadTerminalDraft | undefined
): Promise<void> {
  const shown = readTerminalDraft?.({ detectEmptyFrame: true }) ?? null
  const input =
    shown === null
      ? readUnsentTerminalInput(await readTerminalInputOnHost(ptyId, paneKey))
      : parseUnsentTerminalInput(shown)
  if (!input || input.loss || saveTerminalLine(paneKey, input.words, heldDraft) === null) {
    throw commandRejected()
  }
}

function commandRejected(): Error {
  return new Error(
    translate(
      'components.native-chat.sessionOption.commandRejected',
      'The terminal did not accept the command.'
    )
  )
}

/** The chat message path, so the command clears unsent terminal text instead of joining it. */
async function sendNativeChatCommandAsMessage(
  ptyId: string,
  command: string,
  signal: AbortSignal,
  readTerminalDraft: (() => string | null) | undefined,
  owner?: RemotePtyOwner,
  onSubmit?: () => void
): Promise<boolean> {
  const input = resolveNativeChatInputLineSend(() => readTerminalDraft?.() ?? null)
  if (signal.aborted) {
    return false
  }
  const handle = sendNativeChatMessage(ptyId, command, {
    owner,
    onSubmit,
    ...input,
    // Selects the acknowledged writer that chat messages use; the outcome carries the result.
    onWriteRejected: () => {}
  })
  const abort = (): void => handle.cancel(signal.reason === OUTPUT_LOST)
  if (signal.aborted) {
    abort()
  } else {
    signal.addEventListener('abort', abort, { once: true })
  }
  try {
    return (await handle.outcome) === 'submitted'
  } finally {
    signal.removeEventListener('abort', abort)
  }
}
