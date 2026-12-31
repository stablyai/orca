import { useCallback, useLayoutEffect, useRef } from 'react'
import { useAppStore } from '../../../../../store/index'
import { sendRuntimePtyInput } from '@/runtime/hosted-terminals/input/runtime-terminal-input-send'
import { sendRuntimePtyInputVerified } from '@/runtime/hosted-terminals/input/runtime-terminal-verified-input'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import {
  nativeChatAskRequiresTerminal,
  nativeChatStopSendsSecondEscape,
  shouldStepNativeChatAskAnswer
} from '#shared/native-chat/native-chat-agent-support'
import { buildAskAnswerKeysForAgent } from '#shared/native-chat/input/questions/native-chat-ask-answer-keys-for-agent'
import {
  formatAskAnswer,
  hasAskAnswer,
  type AskAnswerSelection
} from '#shared/native-chat/input/questions/native-chat-ask-answer'
import type { AskPrompt } from '#shared/native-chat/input/questions/native-chat-ask-types'
import {
  sendNativeChatAskAnswer,
  sendNativeChatMessage,
  type NativeChatSendHandle
} from './native-chat-runtime-send'
import { inferQuestionAnsweredFromCurrentStatus } from '../../../../terminal-pane/agent-status/input-inference/agent-question-answered-inference'
import { createAgentInterruptInference } from '../../../../terminal-pane/agent-status/input-inference/agent-interrupt-inference'

// Agent TUIs use Escape to cancel questions or deny approvals.
const ESC = '\x1b'

export type NativeChatInteractiveSend = {
  /** Settles after every write is verified: false means nothing was sent, 'unknown' that part or all may have been. */
  sendAnswer: (
    prompt: AskPrompt,
    selections: AskAnswerSelection[],
    onDeliverySettled?: (delivered: boolean | 'unknown') => void
  ) => { settleAfterMs: number }
  /** Send a raw control string (e.g. an approval option number or ESC) as-is. */
  sendRaw: (raw: string) => void
  /** Send an approval choice: false means it was not sent, a rejection that nobody can tell. A startup-dialog choice names its card so the host can refuse a stale one. */
  sendChoice: (raw: string, requireStartupDialog?: string) => Promise<boolean>
  /** Stop delayed writes without interrupting the agent. */
  cancelPending: () => void
  /** Reject the question without interrupting the session; resolves like sendChoice for its Escape. */
  cancelAsk: () => Promise<boolean>
  cancel: (onSettled?: (ok: boolean) => void) => void
}

/** Reuse composer routing to the live local/remote PTY; selector agents receive keystrokes, other agents pasted messages, and controls raw bytes. */
export function useNativeChatInteractiveSend(
  paneKey: string,
  targetPtyId: string | null,
  agent: AgentType
): NativeChatInteractiveSend {
  // Cancel delayed writes on a new send, Stop or unmount so detached views cannot keep writing PTY bytes.
  const inFlightRef = useRef<NativeChatSendHandle | null>(null)
  const cancelInFlight = useCallback(() => {
    inFlightRef.current?.cancel()
    inFlightRef.current = null
  }, [])
  // A split can rebind without unmounting; cancel during commit before delayed writes can target the replacement PTY.
  useLayoutEffect(() => cancelInFlight, [agent, cancelInFlight, paneKey, targetPtyId])

  const sendRaw = useCallback(
    (raw: string) => {
      if (!targetPtyId) {
        return
      }
      if (globalThis.window?.api?.pty?.refuseLineSuffix?.(targetPtyId, raw)) {
        return
      }
      sendRuntimePtyInput(targetPtyId, raw, 'driving')
    },
    [targetPtyId]
  )

  const sendChoice = useCallback(
    (raw: string, requireStartupDialog?: string): Promise<boolean> =>
      targetPtyId && !globalThis.window?.api?.pty?.refuseLineSuffix?.(targetPtyId, raw)
        ? sendRuntimePtyInputVerified(targetPtyId, raw, 'driving', {
            requireWriteSettlement: true,
            ...(requireStartupDialog !== undefined ? { requireStartupDialog } : {})
          })
        : Promise.resolve(false),
    [targetPtyId]
  )

  const sendRawVerified = useCallback(
    (raw: string): Promise<boolean> => sendChoice(raw).catch(() => false),
    [sendChoice]
  )

  const sendAnswer = useCallback(
    (
      prompt: AskPrompt,
      selections: AskAnswerSelection[],
      onDeliverySettled?: (delivered: boolean | 'unknown') => void
    ): { settleAfterMs: number } => {
      if (nativeChatAskRequiresTerminal(agent)) {
        cancelInFlight()
        onDeliverySettled?.(false)
        return { settleAfterMs: 0 }
      }
      if (!hasAskAnswer(prompt, selections)) {
        return { settleAfterMs: 0 }
      }
      if (!targetPtyId) {
        onDeliverySettled?.(false)
        return { settleAfterMs: 0 }
      }
      cancelInFlight()
      // Selector TUIs ignore pasted labels; Codex uses a different key sequence.
      const stepsAnswer = !prompt.replyAsMessage && shouldStepNativeChatAskAnswer(agent)
      // Capture the question baseline before paced/remote delivery so late settlement cannot clear a replacement question’s wait.
      const questionStatusBaseline = stepsAnswer
        ? useAppStore.getState().agentStatusByPaneKey.get(paneKey)
        : undefined
      let settledHandle: NativeChatSendHandle | null = null
      const onSettled = (delivered: boolean): void => {
        if (settledHandle && inFlightRef.current === settledHandle) {
          // Release completed sends’ timers, promises and prompt callbacks immediately.
          inFlightRef.current = null
        }
        if (delivered && stepsAnswer) {
          inferQuestionAnsweredFromCurrentStatus({
            paneKey,
            getStatusEntry: () => questionStatusBaseline,
            inferQuestionAnswered: (request) =>
              window.api.agentStatus.inferQuestionAnswered(request).catch((err) => {
                console.warn('[agent-question] native-chat inference failed:', err)
                return false
              })
          })
        }
        if (delivered || !settledHandle?.outcome) {
          onDeliverySettled?.(delivered || 'unknown')
          return
        }
        void settledHandle.outcome.then((outcome) =>
          onDeliverySettled?.(outcome === 'not-submitted' ? false : 'unknown')
        )
      }
      const handle: NativeChatSendHandle = stepsAnswer
        ? sendNativeChatAskAnswer(
            targetPtyId,
            buildAskAnswerKeysForAgent(agent, prompt, selections),
            onSettled
          )
        : sendNativeChatMessage(targetPtyId, formatAskAnswer(prompt, selections), {
            onDeliverySettled: onSettled
          })
      // These writes bypass xterm.onData; infer completion only after all paced steps so an early digit cannot dismiss the wait.
      settledHandle = handle
      inFlightRef.current = handle
      return {
        settleAfterMs: handle.settleAfterMs
      }
    },
    [paneKey, targetPtyId, agent, cancelInFlight]
  )

  const cancelAsk = useCallback(() => {
    cancelInFlight()
    if (nativeChatAskRequiresTerminal(agent)) {
      return Promise.resolve(false)
    }
    return sendChoice(ESC)
  }, [agent, cancelInFlight, sendChoice])

  const cancel = useCallback(
    (onSettled?: (ok: boolean) => void) => {
      cancelInFlight()
      if (nativeChatStopSendsSecondEscape(agent) && targetPtyId) {
        // Pace the second Escape like an answer step so the TUI renders its confirm first.
        inFlightRef.current = sendNativeChatAskAnswer(
          targetPtyId,
          [{ raw: ESC }, { raw: ESC }],
          onSettled
        )
        return
      }
      // Why: this Escape bypasses xterm.onData; infer like an acknowledged typed Escape, from the status before it.
      const statusBeforeEscape = useAppStore.getState().agentStatusByPaneKey.get(paneKey) ?? null
      void sendRawVerified(ESC).then((accepted) => {
        onSettled?.(accepted)
        if (!accepted) {
          return
        }
        void createAgentInterruptInference({
          paneKey,
          getStatusEntry: () => useAppStore.getState().agentStatusByPaneKey.get(paneKey),
          inferInterrupt: (request) =>
            window.api.agentStatus.inferInterrupt(request).catch((err) => {
              console.warn('[agent-interrupt] native-chat inference failed:', err)
              return false
            })
        }).observeInputIntent('plain-escape', statusBeforeEscape)
      })
    },
    [agent, cancelInFlight, paneKey, sendRawVerified, targetPtyId]
  )

  return { sendAnswer, sendRaw, sendChoice, cancelPending: cancelInFlight, cancelAsk, cancel }
}
