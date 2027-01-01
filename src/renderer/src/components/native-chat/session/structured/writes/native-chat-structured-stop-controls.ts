import { agentStopDisplayStatus } from '#shared/agent-status/lifecycle/agent-stop-display-status'
import { dropNativeChatPromptWordsOnCancel } from '../../../prompts/native-chat-question-answer-draft'
import type { useStructuredAgentSession } from '../use-structured-agent-session'
import type { NativeChatAfterStopSend } from '../../../composer/submit/native-chat-composer-target'

type StopController = Pick<
  ReturnType<typeof useStructuredAgentSession>,
  'canStop' | 'turnId' | 'stopPressed' | 'stop' | 'queuedMessages' | 'sendsQueue' | 'queueSendsNext'
>

/** Bridge host Stopping with the local request; hold Stop only in flight so repeats can escalate, and queue sends for afterward. */
export function nativeChatStructuredStopControls(
  controller: StopController,
  hostStopping: boolean,
  kickoff?: { live: boolean }
): {
  stopping: boolean
  composer: {
    isWorking: boolean
    isStopping: boolean
    onStop: (() => void) | undefined
    escapeStops: boolean
    turnId: string | null
    steerHead: (() => boolean) | undefined
    afterStop: NativeChatAfterStopSend | undefined
  }
} {
  const stopping =
    agentStopDisplayStatus({
      working: controller.canStop,
      hostStopping,
      stopPressed: controller.stopPressed
    }) === 'stopping'
  const stopInFlight = controller.canStop && controller.stopPressed
  return {
    stopping,
    composer: {
      // Stop is offered whenever the chat looks busy, live only once a turn can be stopped.
      isWorking: controller.canStop || controller.queueSendsNext,
      isStopping: stopInFlight,
      onStop: controller.canStop ? () => void (stopInFlight || controller.stop()) : undefined,
      // A stray Escape (closing the New bot dialog, say) must not stop a new bot's first words.
      escapeStops: !(controller.canStop && kickoff?.live === true),
      turnId: controller.turnId,
      steerHead: stopping ? undefined : controller.queuedMessages.steerHead,
      afterStop: stopping ? (controller.sendsQueue ? 'queue' : 'send') : undefined
    }
  }
}

type Session = ReturnType<typeof useStructuredAgentSession>

/** Cancel the shown prompt at its revision; the host routes a card with no running turn. */
export function cancelStructuredPrompt(
  controller: Pick<Session, 'cancel' | 'turnId' | 'awaitingPromptAuthority'>,
  sessionId: string,
  prompt: Session['prompts'][number] | null
): void {
  if (prompt && !controller.awaitingPromptAuthority) {
    const { itemId, revision } = prompt
    void dropNativeChatPromptWordsOnCancel(sessionId, `${itemId}:${revision}`, async () => {
      const result = await controller.cancel(controller.turnId ?? undefined, {
        itemId,
        expectedRevision: revision
      })
      return result?.cancelled === true
    })
  }
}
