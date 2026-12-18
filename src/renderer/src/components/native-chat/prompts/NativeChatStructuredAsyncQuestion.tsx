import { asyncQuestionSourceScope } from '../../../../../shared/native-chat/input/native-chat-ask'
import { structuredAgentSessionHostKey } from '../../../runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import type { NativeChatStructuredViewProps } from '../native-chat-view-types'
import type { useStructuredAgentSession } from '../session/structured/use-structured-agent-session'
import { nativeChatAskDismissKey } from '../../../../../shared/native-chat/input/questions/native-chat-ask-dismiss-key'
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { focusAtEnd } from '@/lib/text-input/focus/editable-target'
import {
  KEPT_PROMPT_VIEWS,
  useNativeChatViewState
} from '../pane/ownership/native-chat-view-memory'
import type { QueuedMessageCard } from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import type { AgentJournalSubmission } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  type NativeChatAnswerOperation,
  formatAskAnswer
} from '../../../../../shared/native-chat/input/questions/native-chat-ask-answer'
import { createNativeChatAnswerGivenBackHook } from '../../../../../shared/native-chat/input/questions/use-native-chat-answer-given-back'
import { nativeChatAnswerSendIntent } from '../../../../../shared/native-chat/input/composer/native-chat-follow-up-behavior'
import type { NativeChatStructuredComposerTransport } from '../composer/submit/native-chat-structured-composer-transport'
import { NativeChatQuestionCard } from './NativeChatQuestionCard'
import { NativeChatPromptStrip } from './NativeChatPromptCollapse'
import { PROMPT_CARD_FOCUS_TARGET_SELECTOR } from './use-native-chat-prompt-card-focus'
import type { NativeChatLiveSession } from '../session/terminal/read/native-chat-live-session-contract'
import { useNativeChatAsyncQuestions } from './use-native-chat-async-questions'
import {
  useStructuredAgentSessionAsyncQuestionSkip,
  type StructuredAgentSessionAsyncQuestionSkip
} from './use-structured-agent-session-async-question-skip'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { chatPaneKey } from '../../../../../shared/agent-session/view/structured-agent-session-projection'

const NO_SUBMISSIONS: readonly AgentJournalSubmission[] = []

const useNativeChatAnswerGivenBack = createNativeChatAnswerGivenBackHook({ useEffect, useMemo })

type PromptAnswerOperation = NativeChatAnswerOperation & { promptKey: string }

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
  const { prompt, dismiss, ownerKey, answerPending, heldSteers } = useNativeChatAsyncQuestions({
    paneKey,
    sourceKey,
    sourceScope,
    viewKey: paneKey,
    messages: session.messages,
    settled: session.readPhase === 'ready' && !blocked,
    queuedTexts,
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
  const promptKey = prompt ? JSON.stringify([ownerKey, nativeChatAskDismissKey(prompt)]) : undefined
  // Kept with the chat tab: a released chat returns with the question folded if the reader folded it.
  const [collapsed, setCollapsed] = useNativeChatViewState(
    promptKey === undefined ? undefined : `async-question-collapsed:${promptKey}`,
    false,
    KEPT_PROMPT_VIEWS
  )
  const cardContainerRef = useRef<HTMLDivElement>(null)
  const focusOnExpandPromptKeyRef = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (collapsed || promptKey === undefined || focusOnExpandPromptKeyRef.current !== promptKey) {
      focusOnExpandPromptKeyRef.current = null
      return
    }
    focusOnExpandPromptKeyRef.current = null
    const card = cardContainerRef.current?.querySelector<HTMLElement>(
      '[data-native-chat-question-card]'
    )
    if (!card) {
      return
    }
    const target = card.querySelector<HTMLElement>(PROMPT_CARD_FOCUS_TARGET_SELECTOR)
    if (target) {
      focusAtEnd(target, { focusVisible: true })
      return
    }
    card.focus()
  }, [collapsed, promptKey])
  if (!prompt || promptKey === undefined) {
    return null
  }
  return (
    <>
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
          memoryKey={`async-question:${promptKey}`}
          isSubmitting={answerPending || (operation?.promptKey === promptKey && !givenBack)}
          onAnswer={(selections) => {
            const current: PromptAnswerOperation = { promptKey, inFlight: true }
            const sent = send(formatAskAnswer(prompt, selections), [], {
              ...nativeChatAnswerSendIntent(sendFollowUp),
              callerKeepsText: true,
              onCreated: (id) => {
                current.clientMessageId = id
              },
              onSettled: (outcome) =>
                setOperation((active) => {
                  // By its message: a queued card's sighting replaces the kept object.
                  if (active === null || active.clientMessageId !== current.clientMessageId) {
                    return active
                  }
                  // With no message to wait on, its question comes back.
                  if (active.clientMessageId === undefined) {
                    return null
                  }
                  if (outcome === 'unconfirmed') {
                    return { ...active, inFlight: false, unconfirmed: true }
                  }
                  // A returned or dropped answer never reached the host, so its question comes back.
                  return outcome === 'recorded' ? { ...active, inFlight: false } : null
                })
            })
            if (sent) {
              setOperation(current)
            }
          }}
          onCancel={dismiss}
          onCollapse={() => setCollapsed(true)}
        />
      </div>
      {collapsed ? (
        <NativeChatPromptStrip
          card={{ kind: 'question', prompt }}
          onExpand={() => {
            focusOnExpandPromptKeyRef.current = promptKey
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
      sourceKey={JSON.stringify([
        'journal',
        structuredAgentSessionHostKey(props.target),
        agent,
        sessionId,
        epoch
      ])}
      sourceScope={asyncQuestionSourceScope({ kind: 'journal', agent, sessionId, epoch })}
    />
  )
}
