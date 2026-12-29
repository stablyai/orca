import { useTranslate } from '@/i18n/use-translate'
import { useLayoutEffect, useState } from 'react'
import { NativeChatApprovalCard } from '../../native-chat/prompts/NativeChatApprovalCard'
import { NativeChatQuestionCard } from '../../native-chat/prompts/NativeChatQuestionCard'
import { NativeChatStructuredQuestionCard } from '../../native-chat/prompts/NativeChatStructuredQuestionCard'
import { chatApprovalFromJournal } from '../../../../../shared/native-chat/input/native-chat-interactive-prompt'
import { sayNativeChatApprovalTranslated } from '../../native-chat/prompts/native-chat-interactive-prompt'
import { agentSessionPromptQuestions } from '../../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import { formatAskAnswer } from '../../../../../shared/native-chat/input/questions/native-chat-ask-answer'
import type { StructuredPromptItem } from '../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import { asyncQuestionCardKeys } from '../../native-chat/prompts/NativeChatStructuredAsyncQuestion'
import { useStructuredPromptResponseHold } from '../../native-chat/prompts/use-structured-prompt-response-hold'
import type { BotGroupSession } from './BotGroupSessionReader'
import { useBotGroupHeldAnswers } from './use-bot-group-held-answers'
import type { BotGroup, BotGroupMessage } from '../../../../../shared/bots/groups/bot-group'
import type { Bot } from '../../../../../shared/bot-types'
import { botGroupAnswerDraft } from '../../../../../shared/bots/groups/bot-group-answer-draft'
import { botFailure, botFailureText } from '../../../../../shared/bots/core/bot-failure-copy'
import {
  consumeBotLinkPromptAsync,
  markBotLinkManualSelection,
  useBotLinkItemTarget,
  useBotLinkPrompt,
  type BotLinkTarget
} from '@/lib/agent-session/open/bot-link-item-target'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'

type DockGroup = Pick<BotGroup, 'members' | 'replyMode' | 'remoteMembers'>
type PendingAsyncJump = { link: BotLinkTarget; rowId: string }

const NO_PROMPTS: readonly StructuredPromptItem[] = []

export function BotGroupApprovalDock({
  group,
  messages,
  sessions,
  bots,
  post,
  isPosting,
  onError,
  isVisible,
  isFocusedGroup
}: {
  group: DockGroup
  messages: readonly BotGroupMessage[]
  sessions: ReadonlyMap<string, BotGroupSession>
  /** The room's members on its own host. */
  bots: readonly Bot[]
  post: (text: string) => Promise<BotGroupMessage | null>
  isPosting: boolean
  onError: (error: string | null) => void
  isVisible: boolean
  isFocusedGroup: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const { members } = group
  const memberName = (botId: string): string | undefined =>
    bots.find((bot) => bot.id === botId)?.name
  const answers = useBotGroupHeldAnswers(sessions, messages)
  const waiting = members.filter(({ sessionId }) => {
    const session = sessions.get(sessionId)
    if (!session?.asyncQuestion) {
      return Boolean(session?.prompts.length)
    }
    const { promptKey } = asyncQuestionCardKeys(session.asyncQuestion)
    return session.prompts.length > 0 || !answers.recorded(sessionId, promptKey)
  })
  const [selected, setSelected] = useState<string | null>(null)
  // A Needs you Open of one of this room's members replaces a member picked here.
  const linked = useBotLinkItemTarget((state) =>
    members.some((member) => member.sessionId === state.prompt?.sessionId) ? state.prompt : null
  )
  const [seenLink, setSeenLink] = useState(linked)
  const [pendingJump, setPendingJump] = useState<PendingAsyncJump | null>(() =>
    isVisible && isFocusedGroup && linked?.asyncItemId
      ? { link: linked, rowId: linked.asyncItemId }
      : null
  )
  if (seenLink !== linked) {
    const clearedAsync =
      linked !== null &&
      seenLink !== null &&
      seenLink.asyncItemId !== undefined &&
      linked.asyncItemId === undefined &&
      linked.sessionId === seenLink.sessionId &&
      linked.itemId === seenLink.itemId
    setSeenLink(linked)
    if (linked && !clearedAsync) {
      setSelected(null)
      setPendingJump(
        isVisible && isFocusedGroup && linked.asyncItemId
          ? { link: linked, rowId: linked.asyncItemId }
          : null
      )
    } else {
      setPendingJump(null)
    }
  } else if (pendingJump && pendingJump.link !== linked) {
    setPendingJump(null)
  }
  useLayoutEffect(() => {
    if (isVisible && isFocusedGroup) {
      return
    }
    if (pendingJump) {
      setPendingJump(null)
    }
    if (!linked?.asyncItemId) {
      return
    }
    const cleared = consumeBotLinkPromptAsync(linked)
    if (cleared) {
      setSeenLink(cleared)
    }
  }, [isVisible, isFocusedGroup, linked, pendingJump])
  const chooseMember = (botId: string): void => {
    markBotLinkManualSelection()
    setSelected(botId)
    setPendingJump(null)
    const cleared = linked ? consumeBotLinkPromptAsync(linked) : null
    setSeenLink(cleared ?? linked)
  }
  const member =
    waiting.find((member) => member.botId === selected) ??
    waiting.find((member) => member.sessionId === linked?.sessionId) ??
    waiting.find((member) => sessions.get(member.sessionId)?.prompts.length) ??
    waiting[0]
  const session = member && sessions.get(member.sessionId)
  const prompt = useBotLinkPrompt(member?.sessionId ?? '', session?.prompts ?? NO_PROMPTS)
  if (!member || !session) {
    return null
  }
  const { asyncQuestion } = session
  const cardKeys = asyncQuestion && asyncQuestionCardKeys(asyncQuestion)
  const jump =
    pendingJump &&
    isVisible &&
    isFocusedGroup &&
    pendingJump.link.sessionId === member.sessionId &&
    asyncQuestion
      ? pendingJump
      : null
  const jumpStep = jump && asyncQuestion ? asyncQuestion.stepForRow(jump.rowId) : null
  const consumeJump = (): void => {
    if (!jump) {
      return
    }
    const cleared = consumeBotLinkPromptAsync(jump.link)
    if (cleared) {
      setSeenLink(cleared)
    }
    setPendingJump((current) => (current === jump ? null : current))
  }
  const answer = (promptKey: string, text: string): void => {
    const addressed = botGroupAnswerDraft(member.botId, text, group, bots)
    if (addressed === null) {
      onError(botFailureText(botFailure('groupMentionAmbiguous'), t))
    } else {
      void answers.send(member.sessionId, promptKey, () => post(addressed))
    }
  }
  return (
    <div
      className={
        prompt?.body.kind === 'question' || asyncQuestion
          ? 'flex min-h-0 shrink flex-col'
          : undefined
      }
    >
      {waiting.length > 1 ? (
        <div className="mx-auto w-full max-w-3xl shrink-0 px-4">
          <Select value={member.botId} onValueChange={chooseMember}>
            <SelectTrigger className="h-8 w-fit">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {waiting.map((member) => (
                <SelectItem key={member.botId} value={member.botId}>
                  {memberName(member.botId)} {t('bots.groups.needsYou', '· Needs you')}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : (
        <div className="mx-auto w-full max-w-3xl shrink-0 px-4 text-xs text-chat-foreground-faint">
          {memberName(member.botId)} {t('bots.groups.needsYou', '· Needs you')}
        </div>
      )}
      {prompt ? (
        <Request
          key={member.sessionId}
          sessionId={member.sessionId}
          session={session}
          prompt={prompt}
        />
      ) : asyncQuestion && cardKeys ? (
        <NativeChatQuestionCard
          key={cardKeys.promptKey}
          prompt={asyncQuestion.prompt}
          memoryKey={cardKeys.memoryKey}
          isSubmitting={
            asyncQuestion.answerPending ||
            isPosting ||
            answers.holds(member.sessionId, cardKeys.promptKey)
          }
          onAnswer={(selections) =>
            answer(cardKeys.promptKey, formatAskAnswer(asyncQuestion.prompt, selections))
          }
          onCancel={asyncQuestion.dismiss}
          jumpToStep={jumpStep}
          onJumped={jumpStep === null ? undefined : consumeJump}
        />
      ) : null}
    </div>
  )
}

function Request({
  sessionId,
  session,
  prompt
}: {
  sessionId: string
  session: BotGroupSession
  prompt: StructuredPromptItem
}): React.JSX.Element | null {
  const hold = useStructuredPromptResponseHold(session.respond)
  const cancel = () => {
    void session.cancel(session.turnId ?? undefined, {
      itemId: prompt.itemId,
      expectedRevision: prompt.revision
    })
  }
  if (prompt.body.kind === 'approval') {
    return (
      <NativeChatApprovalCard
        approval={chatApprovalFromJournal(prompt.body, sayNativeChatApprovalTranslated)}
        onChoose={(optionId) => void hold.respond(prompt, { kind: 'option', optionId })}
        isSubmitting={hold.holds(prompt)}
        onCancel={cancel}
        shouldFocus={false}
      />
    )
  }
  if (prompt.body.kind === 'question') {
    const key = JSON.stringify([sessionId, session.epoch, prompt.itemId, prompt.revision])
    return (
      <NativeChatStructuredQuestionCard
        key={key}
        memoryKey={key}
        questions={agentSessionPromptQuestions(prompt.body)}
        onAnswer={(response) => void hold.respond(prompt, response)}
        isSubmitting={hold.holds(prompt)}
        onCancel={cancel}
        shouldFocus={false}
      />
    )
  }
  return null
}
