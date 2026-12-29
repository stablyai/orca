import { asyncQuestionSourceScope } from '../../../../../shared/native-chat/input/native-chat-ask'
import { structuredAgentSessionHostKey } from '../../../runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import type { NativeChatStructuredViewProps } from '../native-chat-view-types'
import type { useStructuredAgentSession } from '../session/structured/use-structured-agent-session'
import type { AskPrompt } from '../../../../../shared/native-chat/input/questions/native-chat-ask-types'
import { nativeChatAskDismissKey } from '../../../../../shared/native-chat/input/questions/native-chat-ask-dismiss-key'
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import {
  KEPT_PROMPT_VIEWS,
  useNativeChatViewState
} from '../pane/ownership/native-chat-view-memory'
import type { QueuedMessageCard } from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import type { AgentJournalSubmission } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  type NativeChatAnswerOperation,
  formatAskAnswer,
  nativeChatAnswerEditedAway,
  nativeChatAnswerRecorded
} from '../../../../../shared/native-chat/input/questions/native-chat-ask-answer'
import { createNativeChatAnswerGivenBackHook } from '../../../../../shared/native-chat/input/questions/use-native-chat-answer-given-back'
import { nativeChatAnswerSendIntent } from '../../../../../shared/native-chat/input/composer/native-chat-follow-up-behavior'
import type { NativeChatStructuredComposerTransport } from '../composer/submit/native-chat-structured-composer-transport'
import { NativeChatQuestionCard } from './NativeChatQuestionCard'
import { NativeChatPromptStrip } from './NativeChatPromptCollapse'
import { focusPromptCard } from '@/lib/text-input/focus/use-native-chat-prompt-card-focus'
import type { NativeChatLiveSession } from '../session/terminal/read/native-chat-live-session-contract'
import {
  type SubmittedAsyncAnswer,
  useNativeChatAsyncQuestions
} from './use-native-chat-async-questions'
import {
  useStructuredAgentSessionAsyncQuestionSkip,
  type StructuredAgentSessionAsyncQuestionSkip
} from './use-structured-agent-session-async-question-skip'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'

const NO_SUBMISSIONS: readonly AgentJournalSubmission[] = []

const useNativeChatAnswerGivenBack = createNativeChatAnswerGivenBackHook({ useEffect, useMemo })

type PromptAnswerOperation = NativeChatAnswerOperation & {
  promptKey: string
  submitted?: SubmittedAsyncAnswer
}

/** Reads a new question out. Mounted before any question, so a screen reader hears the words arrive. */
export function NativeChatAsyncQuestionAnnouncement({
  announcement
}: Pick<ReturnType<typeof useNativeChatAsyncQuestions>, 'announcement'>): React.JSX.Element {
  return (
    <span className="sr-only" role="status" aria-live="polite">
      <span key={announcement.id}>{announcement.text}</span>
    </span>
  )
}

/** Async questions leave the composer usable; the next ordinary send answers them, and Skip hides
 *  them on every device where the host saves it, else on this screen only. */
export function NativeChatStructuredAsyncQuestion({
  paneKey,
  skip,
  session,
  sourceKey,
  sourceScope,
  blocked = false,
  send,
  sendFollowUp,
  queuedCards,
  submissions = NO_SUBMISSIONS,
  working = false
}: {
  paneKey: string
  /** The host's saved Skip; absent on a host that keeps none. */
  skip?: StructuredAgentSessionAsyncQuestionSkip
  sourceKey: string
  sourceScope: string
  blocked?: boolean
  session: Pick<NativeChatLiveSession, 'messages' | 'readPhase'>
  send: NativeChatStructuredComposerTransport['send']
  sendFollowUp?: NativeChatStructuredComposerTransport['sendFollowUp']
  queuedCards?: readonly Pick<QueuedMessageCard, 'messageId' | 'text' | 'hold'>[]
  submissions?: readonly AgentJournalSubmission[]
  working?: boolean
}): React.JSX.Element | null {
  // Kept with the chat tab: a chat released mid-send returns still holding its answer. Each rewind starts a
  // new scope, so only the newest few settled ones are kept.
  const [operation, setOperation] = useNativeChatViewState<PromptAnswerOperation | null>(
    `async-answer:${sourceScope}`,
    null,
    KEPT_PROMPT_VIEWS
  )
  const queuedTexts = useMemo(() => queuedCards?.map((card) => card.text), [queuedCards])
  const {
    prompt: visible,
    promptForQueue,
    omittedOccurrences,
    announcement,
    dismiss,
    ownerKey,
    answerPending,
    heldSteers
  } = useNativeChatAsyncQuestions({
    paneKey,
    sourceKey,
    sourceScope,
    viewKey: paneKey,
    messages: session.messages,
    settled: session.readPhase === 'ready' && !blocked,
    queuedTexts,
    submittedAnswer: operation?.submitted,
    skip
  })
  // A held steer is its queue card: withdrawn before its handoff, it gives its answer back.
  const answerCards = useMemo(
    () => (heldSteers.length > 0 ? [...(queuedCards ?? []), ...heldSteers] : queuedCards),
    [queuedCards, heldSteers]
  )
  const givenBack = useNativeChatAnswerGivenBack([operation, setOperation], {
    submissions,
    queuedCards: answerCards,
    working
  })
  const prompt = useMemo(() => {
    if (!queuedCards || !operation?.inFlight || givenBack) {
      return visible
    }
    // A local sending row can vanish before the host publishes its queue. Keep only the same ask.
    const others = queuedCards.filter(
      (card) => card.hold !== 'sending' || card.messageId !== operation.clientMessageId
    )
    if (others.length === queuedCards.length) {
      return visible
    }
    const pending = promptForQueue(others.map((card) => card.text))
    return pending &&
      asyncQuestionCardKeys({ ownerKey, prompt: pending }).promptKey === operation.promptKey
      ? pending
      : visible
  }, [givenBack, operation, ownerKey, promptForQueue, queuedCards, visible])
  const keys = prompt ? asyncQuestionCardKeys({ ownerKey, prompt }) : null
  const [collapsed, setCollapsed] = useNativeChatViewState(
    keys ? `async-question-collapsed:${keys.promptKey}` : undefined,
    false,
    KEPT_PROMPT_VIEWS
  )
  const cardContainerRef = useRef<HTMLDivElement>(null)
  // One-shot: the Expand toggle unmounts under focus, so only that click hands focus to the card.
  const focusOnExpandRef = useRef(false)
  useLayoutEffect(() => {
    if (collapsed || !focusOnExpandRef.current) {
      return
    }
    focusOnExpandRef.current = false
    const card = cardContainerRef.current?.querySelector<HTMLElement>(
      '[data-native-chat-question-card]'
    )
    if (card) {
      focusPromptCard(card)
    }
  }, [collapsed])
  const status = <NativeChatAsyncQuestionAnnouncement announcement={announcement} />
  if (!prompt || !keys) {
    return status
  }
  const { promptKey, memoryKey } = keys
  const answer = operation?.promptKey === promptKey ? operation : null
  if (answer && nativeChatAnswerRecorded(answer, submissions)) {
    return status
  }
  const editedAway = answer && nativeChatAnswerEditedAway(answer, answerCards, submissions)
  return (
    <>
      {status}
      <div
        ref={cardContainerRef}
        data-native-chat-dock-contents
        hidden={collapsed}
        inert={collapsed}
        className="contents"
      >
        <NativeChatQuestionCard
          key={promptKey}
          prompt={prompt}
          memoryKey={memoryKey}
          isSubmitting={answerPending || (answer !== null && !givenBack && !editedAway)}
          onCollapse={() => setCollapsed(true)}
          onAnswer={(selections) => {
            // A later ask can be answered before the earlier direct answer reaches the agent.
            const saved = operation?.submitted
            const pending =
              saved &&
              submissions.some(
                (row) =>
                  row.clientMessageId === saved.clientMessageId && row.dispatchState === 'pending'
              )
                ? { ...operation, inFlight: false }
                : null
            const current: PromptAnswerOperation = { promptKey, inFlight: true }
            const sent = send(formatAskAnswer(prompt, selections), [], {
              ...nativeChatAnswerSendIntent(sendFollowUp),
              callerKeepsText: true,
              onCreated: (id) => {
                current.clientMessageId = id
                current.submitted = pending?.submitted ?? {
                  clientMessageId: id,
                  omitted: omittedOccurrences(prompt.occurrenceIds)
                }
              },
              onSettled: (outcome) =>
                setOperation((active) => {
                  // By its message: a queued card's sighting replaces the kept object.
                  if (active === null || active.clientMessageId !== current.clientMessageId) {
                    return active
                  }
                  // With no message to wait on, its question comes back.
                  if (active.clientMessageId === undefined) {
                    return pending
                  }
                  if (outcome === 'unconfirmed') {
                    return { ...active, inFlight: false, unconfirmed: true }
                  }
                  // A returned or dropped answer never reached the host, so its question comes back.
                  return outcome === 'recorded' ? { ...active, inFlight: false } : pending
                })
            })
            if (sent) {
              setOperation(current)
            }
          }}
          onCancel={() => dismiss(prompt)}
        />
      </div>
      {collapsed ? (
        <NativeChatPromptStrip
          card={{ kind: 'question', prompt }}
          onExpand={() => {
            focusOnExpandRef.current = true
            setCollapsed(false)
          }}
        />
      ) : null}
    </>
  )
}

function NativeChatHostAsyncQuestion({
  target,
  sessionId,
  ...props
}: Omit<React.ComponentProps<typeof NativeChatStructuredAsyncQuestion>, 'skip'> & {
  target: RuntimeClientTarget
  sessionId: string
}): React.JSX.Element | null {
  const skip = useStructuredAgentSessionAsyncQuestionSkip(target, sessionId)
  return <NativeChatStructuredAsyncQuestion {...props} skip={skip} />
}

export function nativeChatStructuredAsyncQuestion(
  props: Pick<NativeChatStructuredViewProps, 'target' | 'agent' | 'sessionId' | 'tabId'>,
  controller: Pick<
    ReturnType<typeof useStructuredAgentSession>,
    'epoch' | 'prompts' | 'submissions' | 'isWorking'
  >,
  session: Pick<NativeChatLiveSession, 'messages' | 'readPhase'>,
  transport: Pick<NativeChatStructuredComposerTransport, 'send' | 'sendFollowUp'>,
  submits: {
    queuedMessages: { cards: readonly Pick<QueuedMessageCard, 'messageId' | 'text' | 'hold'>[] }
  }
): React.JSX.Element {
  const { agent, sessionId } = props
  const { epoch } = controller
  return (
    <NativeChatHostAsyncQuestion
      target={props.target}
      sessionId={sessionId}
      paneKey={chatPaneKey(sessionId)}
      session={session}
      submissions={controller.submissions}
      working={controller.isWorking}
      send={transport.send}
      sendFollowUp={transport.sendFollowUp}
      queuedCards={submits.queuedMessages.cards}
      blocked={controller.prompts[0] != null}
      {...structuredAsyncQuestionSource(props.target, agent, sessionId, epoch)}
    />
  )
}

/** One async question's card: `promptKey` is its identity, `memoryKey` keeps its typed answer. */
export function asyncQuestionCardKeys({
  ownerKey,
  prompt
}: {
  ownerKey: string
  prompt: AskPrompt
}): { promptKey: string; memoryKey: string } {
  const promptKey = JSON.stringify([ownerKey, nativeChatAskDismissKey(prompt)])
  return { promptKey, memoryKey: `async-question:${promptKey}` }
}

/** Where a structured chat's async questions come from: the host's journal at this epoch. */
export function structuredAsyncQuestionSource(
  target: RuntimeClientTarget,
  agent: string,
  sessionId: string,
  epoch: string | null
): { sourceKey: string; sourceScope: string } {
  return {
    sourceKey: JSON.stringify([
      'journal',
      structuredAgentSessionHostKey(target),
      agent,
      sessionId,
      epoch
    ]),
    sourceScope: asyncQuestionSourceScope({ kind: 'journal', agent, sessionId, epoch })
  }
}
