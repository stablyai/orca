import { useTranslate } from '@/i18n/use-translate'
import { useState } from 'react'
import { NativeChatApprovalCard } from '../native-chat/prompts/NativeChatApprovalCard'
import { NativeChatQuestionCard } from '../native-chat/prompts/NativeChatQuestionCard'
import { NativeChatStructuredQuestionCard } from '../native-chat/prompts/NativeChatStructuredQuestionCard'
import { chatApprovalFromJournal } from '../../../../shared/native-chat/input/native-chat-interactive-prompt'
import { sayNativeChatApprovalTranslated } from '../native-chat/prompts/native-chat-interactive-prompt'
import { agentSessionPromptQuestions } from '../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import { formatAskAnswer } from '../../../../shared/native-chat/input/questions/native-chat-ask-answer'
import type { StructuredPromptItem } from '../../../../shared/agent-session/view/structured-agent-session-message-projection'
import { asyncQuestionCardKeys } from '../native-chat/prompts/NativeChatStructuredAsyncQuestion'
import { useStructuredPromptResponseHold } from '../native-chat/prompts/use-structured-prompt-response-hold'
import type { BotGroupSession } from './BotGroupSessionReader'
import { useBotGroupHeldAnswers } from './use-bot-group-held-answers'
import {
  WORKSPACE_SESSION,
  type BotGroup,
  type BotGroupMessage
} from '../../../../shared/bots/bot-group'
import type { Bot } from '../../../../shared/bot-types'
import { botGroupAnswerDraft } from '../../../../shared/bots/bot-group-answer-draft'
import { botFailure, botFailureText } from '../../../../shared/bots/bot-failure-copy'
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

type DockGroup = Pick<BotGroup, 'id' | 'members' | 'replyMode' | 'remoteMembers'>

const NO_PROMPTS: readonly StructuredPromptItem[] = []

export function BotGroupApprovalDock({
  group,
  threadId,
  messages,
  sessions,
  bots,
  post,
  isPosting,
  onError,
  onLocateOriginal
}: {
  group: DockGroup
  threadId?: string
  messages: readonly BotGroupMessage[]
  sessions: ReadonlyMap<string, BotGroupSession>
  /** The room's members on its own host. */
  bots: readonly Bot[]
  post: (text: string) => Promise<BotGroupMessage | null>
  isPosting: boolean
  onError: (error: string | null) => void
  onLocateOriginal?: (messageId: string) => Promise<boolean> | void
}): React.JSX.Element | null {
  const t = useTranslate()
  const memberName = (botId: string): string | undefined =>
    bots.find((bot) => bot.id === botId)?.name
  const waiting = roomPrompts(group, threadId, messages, sessions)
  const answers = useBotGroupHeldAnswers(sessions, messages)
  const [selected, setSelected] = useState<string | null>(null)
  // A Needs you Open of one of this room's members replaces a member picked here.
  const linked = useBotLinkItemTarget((state) =>
    waiting.some((member) => member.sessionId === state.prompt?.sessionId) ? state.prompt : null
  )
  const [seenLink, setSeenLink] = useState(linked)
  if (seenLink !== linked) {
    setSeenLink(linked)
    if (linked) {
      setSelected(null)
    }
  }
  const member =
    waiting.find((member) => member.key === selected) ??
    waiting.find(
      (member) =>
        member.sessionId === linked?.sessionId &&
        (!member.prompt || member.prompt.itemId === linked?.itemId)
    ) ??
    waiting.find((member) => sessions.get(member.sessionId)?.prompts.length) ??
    waiting[0]
  const session = member && sessions.get(member.sessionId)
  const linkedPrompt = useBotLinkPrompt(member?.sessionId ?? '', session?.prompts ?? NO_PROMPTS)
  if (!member || !session) {
    return null
  }
  const prompt = member.prompt ?? linkedPrompt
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
          <Select value={member.key} onValueChange={setSelected}>
            <SelectTrigger className="h-8 w-fit">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {waiting.map((member, index) => (
                <SelectItem key={member.key} value={member.key}>
                  {memberName(member.botId)}{' '}
                  {member.prompt ? `#${member.sequence} · ${index + 1} ` : null}
                  {t('bots.groups.needsYou', '· Needs you')}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : (
        <div className="mx-auto flex w-full max-w-3xl shrink-0 items-center gap-2 px-4 text-xs text-chat-foreground-faint">
          <span>
            {memberName(member.botId)}{' '}
            {member.sequence !== undefined ? `#${member.sequence} ` : null}
            {t('bots.groups.needsYou', '· Needs you')}
          </span>
          {member.messageId && onLocateOriginal ? (
            <button type="button" onClick={() => void onLocateOriginal(member.messageId!)}>
              {t('bots.groups.workspace.locateOriginal', 'Locate original post')}
            </button>
          ) : null}
        </div>
      )}
      {prompt ? (
        <Request key={member.key} scope={member.key} session={session} prompt={prompt} />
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
        />
      ) : null}
    </div>
  )
}

function Request({
  scope,
  session,
  prompt
}: {
  scope: string
  session: BotGroupSession
  prompt: StructuredPromptItem
}): React.JSX.Element | null {
  const hold = useStructuredPromptResponseHold(session.respond, scope)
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
    return (
      <NativeChatStructuredQuestionCard
        key={`${prompt.itemId}:${prompt.revision}`}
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

type RoomPrompt = {
  key: string
  botId: string
  sessionId: string
  sequence?: number
  messageId?: string
  prompt?: StructuredPromptItem
}
function roomPrompts(
  group: DockGroup,
  threadId: string | undefined,
  messages: readonly BotGroupMessage[],
  sessions: ReadonlyMap<string, BotGroupSession>
) {
  const waiting: RoomPrompt[] = []
  for (const member of group.members) {
    const session = sessions.get(member.sessionId)
    if (session?.prompts.length || session?.asyncQuestion) {
      waiting.push({ ...member, key: member.sessionId })
    }
  }
  const claimed = new Map<string, RoomPrompt | null>()
  for (const message of messages) {
    if (message.groupId !== group.id || message.threadId !== threadId) {
      continue
    }
    for (const turn of message.turns) {
      const { sessionId, botId, operationId, workspaceMemberSessionId } = turn
      if (
        (!sessionId.startsWith(WORKSPACE_SESSION) &&
          !sessionId.startsWith('bot-workspace-worker-')) ||
        turn.revoked ||
        turn.error !== undefined ||
        turn.frozenItems ||
        !group.members.some(
          (m) =>
            m.botId === botId &&
            m.sessionId === workspaceMemberSessionId &&
            (m.stoppedThroughSequence ?? 0) < (message.rootSequence ?? message.sequence)
        )
      ) {
        continue
      }
      const session = sessions.get(sessionId)
      if (!session?.prompts.length) {
        continue
      }
      const items = sessionId.startsWith('bot-workspace-worker-')
        ? session.prompts.filter((p) => p.body.kind === 'approval' || p.body.kind === 'question')
        : session.groupTurnItems(operationId)
      for (const prompt of session.prompts) {
        if (
          prompt.body.resolution.state !== 'pending' ||
          !items.some(
            (item) =>
              item.itemId === prompt.itemId &&
              item.revision === prompt.revision &&
              item.body.kind === prompt.body.kind
          )
        ) {
          continue
        }
        const ref = JSON.stringify([sessionId, prompt.itemId, prompt.revision])
        const key = JSON.stringify([
          group.id,
          threadId,
          botId,
          workspaceMemberSessionId,
          operationId,
          ref
        ])
        const prior = claimed.get(ref)
        claimed.set(
          ref,
          prior === undefined || prior?.key === key
            ? {
                key,
                botId,
                sessionId,
                prompt,
                sequence: message.sequence,
                messageId: message.rootRequestId ?? message.id
              }
            : null
        )
      }
    }
  }
  for (const item of claimed.values()) {
    if (item) {
      waiting.push(item)
    }
  }
  return waiting
}
