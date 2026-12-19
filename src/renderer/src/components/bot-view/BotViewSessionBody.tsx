// One of a bot's chats in the Bots page's right panel: its last words and steps, the question or
// approval it waits on (answered here, as the chat draws it), and a box to message it, so a new ask
// or a word to a working agent never leaves the page.
import { useEffect, useRef, useState } from 'react'
import { ArrowUp, Wrench } from 'lucide-react'
import { toast } from 'sonner'
import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { NativeChatApprovalCard } from '@/components/native-chat/prompts/NativeChatApprovalCard'
import { NativeChatQuestionCard } from '@/components/native-chat/prompts/NativeChatQuestionCard'
import { sayNativeChatApprovalTranslated } from '@/components/native-chat/prompts/native-chat-interactive-prompt'
import { sendStructuredAgentSessionMessage } from '@/components/native-chat/session/structured/delivery/structured-agent-session-message-sender'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { botTarget } from '@/lib/bot-hosts'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  agentSessionPromptQuestions,
  type AgentSessionPromptResponse
} from '../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import type { StructuredPromptItem } from '../../../../shared/agent-session/view/structured-agent-session-message-projection'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { chatApprovalFromJournal } from '../../../../shared/native-chat/input/native-chat-interactive-prompt'
import {
  structuredQuestionAnswers,
  structuredQuestionCard
} from '../../../../shared/native-chat/input/questions/structured-agent-question-card'
import { botErrorMessage } from '../bots/bot-presentation'
import { useBotSessionPrompt, type BotSessionPrompt } from '../bots/use-bot-session-prompt'
import { botViewFeed } from './bot-view-feed'
import { returnBotViewDraft, useBotViewDraft } from './bot-view-drafts'
import type { BotViewSelection } from './bot-view-selection'

type SessionSelection = Extract<BotViewSelection, { kind: 'session' }>

/** The question or approval the chat waits on, drawn as the chat draws it and answered from here. */
function PromptCard({
  sessionId,
  prompt,
  respond,
  cancel,
  holds
}: {
  sessionId: string
  prompt: StructuredPromptItem
  respond: BotSessionPrompt['respond']
  cancel: BotSessionPrompt['cancel']
  holds: BotSessionPrompt['holds']
}): React.JSX.Element {
  const send = (response: AgentSessionPromptResponse): void => {
    void respond(prompt, response).catch((error: unknown) => toast.error(botErrorMessage(error)))
  }
  // Skip, as in the chat: it also lets a card send its answered questions past optional empty ones.
  const skip = (): void => {
    void cancel(prompt).catch((error: unknown) => toast.error(botErrorMessage(error)))
  }
  const memoryKey = `bot-view:${sessionId}:${prompt.itemId}:${prompt.revision}`
  if (prompt.body.kind === 'approval') {
    return (
      <div className="shrink-0 px-1 pt-2">
        <NativeChatApprovalCard
          key={memoryKey}
          approval={chatApprovalFromJournal(prompt.body, sayNativeChatApprovalTranslated)}
          memoryKey={memoryKey}
          onChoose={(optionId) => send({ kind: 'option', optionId })}
          onCancel={skip}
          isSubmitting={holds(prompt)}
          shouldFocus
          wrapOptions
        />
      </div>
    )
  }
  const questions = agentSessionPromptQuestions(prompt.body)
  const card = structuredQuestionCard(questions)
  return (
    <div className="shrink-0 px-1 pt-2">
      <NativeChatQuestionCard
        key={memoryKey}
        prompt={card.prompt}
        allowOther={card.allowOther}
        freeTextInputs={card.freeTextInputs}
        memoryKey={memoryKey}
        onAnswer={(selections) => {
          const answers = structuredQuestionAnswers(questions, selections)
          if (answers) {
            send({ kind: 'answers', answers })
          }
        }}
        onCancel={skip}
        isSubmitting={holds(prompt)}
        shouldFocus
        look={{ frameClassName: 'bg-transparent' }}
      />
    </div>
  )
}

/** Its last words and steps, newest at the bottom, as the chat's tail. */
function SessionFeed({
  items,
  working
}: {
  items: readonly AgentJournalRenderItem[]
  working: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const entries = botViewFeed(items)
  const scroller = useRef<HTMLDivElement | null>(null)
  // Whether the reader sits at the bottom: only then does a new or growing line pull the view along.
  const pinned = useRef(true)
  const last = entries.at(-1)
  const lastKey = last?.key
  // A streaming reply grows under the same key, so its text (or tool count) is followed too.
  const lastGrowth =
    last?.kind === 'tools' ? last.tools.reduce((sum, tool) => sum + tool.count, 0) : last?.text
  useEffect(() => {
    const node = scroller.current
    if (node && pinned.current) {
      node.scrollTop = node.scrollHeight
    }
  }, [lastKey, lastGrowth, working])
  return (
    <div
      ref={scroller}
      role="log"
      aria-live="polite"
      aria-label={t('components.botView.conversation', 'Conversation')}
      onScroll={(event) => {
        const node = event.currentTarget
        pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < 24
      }}
      className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-4 py-3"
    >
      {entries.length === 0 && !working ? (
        <p className="text-sm text-muted-foreground">
          {t('components.botView.noMessages', 'Nothing said here yet.')}
        </p>
      ) : null}
      {entries.map((entry) =>
        entry.kind === 'tools' ? (
          <p
            key={entry.key}
            className="flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground"
          >
            {entry.running ? (
              <AgentWorkingSpinner size={8} />
            ) : (
              <Wrench aria-hidden className="size-3 shrink-0" />
            )}
            <span className="truncate font-mono">
              {entry.tools
                .map((tool) => (tool.count > 1 ? `${tool.name} ×${tool.count}` : tool.name))
                .join(' · ')}
            </span>
          </p>
        ) : entry.kind === 'user' ? (
          <p
            key={entry.key}
            className="ml-8 self-end rounded-lg bg-accent px-2.5 py-1.5 text-[13px] whitespace-pre-wrap [overflow-wrap:anywhere]"
          >
            {entry.text}
          </p>
        ) : (
          <p
            key={entry.key}
            className="text-[13px] leading-5 whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]"
          >
            {entry.text}
          </p>
        )
      )}
      {working ? (
        <p className="flex items-center gap-1.5 text-xs text-agent-working">
          <AgentWorkingSpinner size={9} />
          {t('components.botView.working', 'Working')}
        </p>
      ) : null}
    </div>
  )
}

/** A line to the chat: a new ask for the bot, or a word to an agent mid-task. Enter sends. */
function SessionComposer({
  selection,
  working
}: {
  selection: SessionSelection
  working: boolean
}): React.JSX.Element {
  const t = useTranslate()
  // Kept per chat outside the panel, so switching chats or closing it loses neither a draft nor a
  // message that fails to send meanwhile.
  const draftKey = `${selection.bot.hostId}/${selection.sessionId}`
  const [text, setText] = useBotViewDraft(draftKey)
  const [sending, setSending] = useState(false)
  const input = useRef<HTMLTextAreaElement | null>(null)
  useEffect(() => input.current?.focus({ preventScroll: true }), [])
  const send = async (): Promise<void> => {
    const words = text.trim()
    if (!words || sending) {
      return
    }
    const sent = sendStructuredAgentSessionMessage({
      sessionId: selection.sessionId,
      target: botTarget(selection.bot),
      text: words,
      callerKeepsText: true
    })
    if (!sent) {
      toast.error(
        t('components.botView.sendBusy', 'This chat is still sending. Try again in a moment.')
      )
      return
    }
    setSending(true)
    setText('')
    const outcome = await sent.outcome.catch(() => 'dropped' as const)
    setSending(false)
    if (outcome === 'unconfirmed') {
      toast(t('components.botView.sendUnconfirmed', 'Sent, but Orca couldn’t confirm it arrived.'))
    } else if (outcome !== 'recorded') {
      // Back in the chat's draft (shown now, or when the chat is opened again), ahead of anything
      // typed meanwhile.
      returnBotViewDraft(draftKey, words)
      toast.error(t('components.botView.sendFailed', 'Couldn’t send it. It’s back in the box.'))
    }
  }
  return (
    <div className="shrink-0 border-t border-border/60 p-3">
      <div className="flex items-end gap-2 rounded-xl border border-border bg-background px-3 py-2 focus-within:ring-2 focus-within:ring-ring/50">
        <textarea
          ref={input}
          data-bot-view-composer=""
          rows={2}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              void send()
            }
          }}
          placeholder={
            working
              ? t('components.botView.messageWorking', 'Tell it something while it works…')
              : t('components.botView.messagePlaceholder', 'Ask {{name}} something new…', {
                  name: selection.bot.name
                })
          }
          aria-label={t('components.botView.message', 'Message')}
          className="max-h-40 min-h-10 flex-1 resize-none bg-transparent text-[13px] leading-5 outline-none placeholder:text-muted-foreground"
        />
        <Button
          type="button"
          size="icon-xs"
          disabled={!text.trim() || sending}
          onClick={() => void send()}
          aria-label={t('components.botView.send', 'Send')}
        >
          <ArrowUp aria-hidden className="size-3.5" />
        </Button>
      </div>
    </div>
  )
}

export function BotViewSessionBody({
  selection,
  onAnswered
}: {
  selection: SessionSelection
  onAnswered: () => void
}): React.JSX.Element {
  const { sessionId } = selection
  // Asks for the reply as it streams, as the chat does, so the feed follows it live.
  const { prompt, items, respond, cancel, holds } = useBotSessionPrompt(selection.bot, sessionId, {
    showsReplyText: true
  })
  // The ask it showed is answered (here or anywhere): on to the next one, if any waits.
  const asked = useRef(false)
  useEffect(() => {
    if (prompt) {
      asked.current = true
    } else if (asked.current) {
      asked.current = false
      onAnswered()
    }
  }, [prompt, onAnswered])
  const working = useAppStoreKey(
    'agentStatusByPaneKey',
    (statuses) => statuses.get(chatPaneKey(sessionId))?.state === 'working'
  )
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SessionFeed items={items} working={working && !prompt} />
      {/* While it waits on an answer the chat takes no message, as the chat's own composer steps aside. */}
      {prompt ? (
        <PromptCard
          sessionId={sessionId}
          prompt={prompt}
          respond={respond}
          cancel={cancel}
          holds={holds}
        />
      ) : (
        <SessionComposer selection={selection} working={working} />
      )}
    </div>
  )
}
