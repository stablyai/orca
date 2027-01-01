import { useTranslate } from '@/i18n/use-translate'
import { useState } from 'react'
import { NativeChatApprovalCard } from '../../native-chat/prompts/NativeChatApprovalCard'
import { NativeChatQuestionCard } from '../../native-chat/prompts/NativeChatQuestionCard'
import { NativeChatStructuredQuestionCard } from '../../native-chat/prompts/NativeChatStructuredQuestionCard'
import type { NativeChatComposerRoom } from '@/components/native-chat/composer/native-chat-composer-types'
import { NativeChatBotChatRoomContext } from '@/components/native-chat/native-chat-room-context'
import { BotWorkspaceChatRoom } from '../chats/use-bot-chat-composer-room'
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
  useBotLinkItemTarget,
  useBotLinkPrompt
} from '@/lib/agent-session/open/bot-link-item-target'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'

type DockGroup = Pick<BotGroup, 'members' | 'replyMode' | 'remoteMembers'>

const NO_PROMPTS: readonly StructuredPromptItem[] = []

export function BotGroupApprovalDock({
  group,
  messages,
  sessions,
  bots,
  room,
  post,
  isPosting,
  onError
}: {
  group: DockGroup
  messages: readonly BotGroupMessage[]
  sessions: ReadonlyMap<string, BotGroupSession>
  /** The room's members on its own host. */
  bots: readonly Bot[]
  room?: NativeChatComposerRoom
  post: (text: string) => Promise<BotGroupMessage | null>
  isPosting: boolean
  onError: (error: string | null) => void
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
  if (seenLink !== linked) {
    setSeenLink(linked)
    if (linked) {
      setSelected(null)
    }
  }
  const member =
    waiting.find((member) => member.botId === selected) ??
    waiting.find((member) => member.sessionId === linked?.sessionId) ??
    waiting.find((member) => sessions.get(member.sessionId)?.prompts.length) ??
    waiting[0]
  const session = member && sessions.get(member.sessionId)
  const memberBot = member ? bots.find((bot) => bot.id === member.botId) : undefined
  const prompt = useBotLinkPrompt(member?.sessionId ?? '', session?.prompts ?? NO_PROMPTS)
  if (!member || !session) {
    return null
  }
  const { asyncQuestion } = session
  const cardKeys = asyncQuestion && asyncQuestionCardKeys(asyncQuestion)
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
          <Select value={member.botId} onValueChange={setSelected}>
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
        memberBot ? (
          <BotWorkspaceChatRoom
            key={member.sessionId}
            workspaceId={memberBot.folderWorkspaceId}
            hostId={memberBot.hostId}
            sessionId={member.sessionId}
          >
            <Request sessionId={member.sessionId} session={session} prompt={prompt} />
          </BotWorkspaceChatRoom>
        ) : (
          <Request
            key={member.sessionId}
            sessionId={member.sessionId}
            session={session}
            prompt={prompt}
          />
        )
      ) : asyncQuestion && cardKeys ? (
        <NativeChatBotChatRoomContext.Provider value={room}>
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
          />
        </NativeChatBotChatRoomContext.Provider>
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
        key={`${prompt.itemId}:${prompt.revision}`}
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
