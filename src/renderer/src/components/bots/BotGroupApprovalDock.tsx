import { useTranslate } from '@/i18n/use-translate'
import { useState } from 'react'
import { cn } from '@/lib/class-names'
import { approvalCardFrameClasses } from '../native-chat/prompts/native-chat-approval-card-frame'
import {
  isPlanApprovalSubject,
  isUrlApprovalSubject
} from '../../../../shared/agent-session/requests/prompts/agent-session-approval-subject'
import { NativeChatApprovalCard } from '../native-chat/prompts/NativeChatApprovalCard'
import { NativeChatStructuredQuestionCard } from '../native-chat/prompts/NativeChatStructuredQuestionCard'
import { chatApprovalFromJournal } from '../../../../shared/native-chat/input/native-chat-interactive-prompt'
import { sayNativeChatApprovalTranslated } from '../native-chat/prompts/native-chat-interactive-prompt'
import { agentSessionPromptQuestions } from '../../../../shared/agent-session/requests/prompts/agent-session-question-answer'
import { useStructuredPromptResponseHold } from '../native-chat/prompts/use-structured-prompt-response-hold'
import type { BotGroupSession } from './BotGroupSessionReader'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { useBots } from '@/lib/bot-catalog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'

export function BotGroupApprovalDock({
  group,
  sessions
}: {
  group: Pick<BotGroup, 'hostId' | 'members'>
  sessions: ReadonlyMap<string, BotGroupSession>
}): React.JSX.Element | null {
  const t = useTranslate()
  const bots = useBots()
  const { members } = group
  // Ids are random per host; the room's members are its own host's bots.
  const memberName = (botId: string): string =>
    bots.find((bot) => bot.id === botId && bot.hostId === group.hostId)?.name ??
    t('bots.groups.unavailableBot', 'Unavailable bot')
  const waiting = members.filter((member) => sessions.get(member.sessionId)?.prompts.length)
  const [selected, setSelected] = useState<string | null>(null)
  const member = waiting.find((member) => member.botId === selected) ?? waiting[0]
  const session = member && sessions.get(member.sessionId)
  const prompt = session?.prompts[0]
  if (!member || !session || !prompt) {
    return null
  }
  const body = prompt.body
  const frame = approvalCardFrameClasses({
    stacked: true,
    joined: false,
    quiet:
      body.kind === 'approval' &&
      !isUrlApprovalSubject(body.subject) &&
      !isPlanApprovalSubject(body.subject)
  })
  const name = memberName(member.botId)
  const needsYou = t('bots.groups.needsYou', '· Needs you')
  const label = (
    <>
      <span className="truncate" title={name}>
        {name}
      </span>
      <span className="shrink-0 text-chat-foreground-faint">{needsYou}</span>
    </>
  )
  const scope = JSON.stringify([group.hostId, member.sessionId])
  const promptKey = `${scope}:${prompt.itemId}:${prompt.revision}`
  return (
    <div className="flex min-h-0 shrink flex-col">
      <div className={cn(frame.gutter, 'shrink-0 pb-0')}>
        <div className={frame.column}>
          {waiting.length > 1 ? (
            <Select value={member.botId} onValueChange={setSelected}>
              <SelectTrigger size="xs" className="max-w-full">
                <SelectValue>{label}</SelectValue>
              </SelectTrigger>
              <SelectContent
                position="popper"
                align="start"
                className="max-w-[min(20rem,calc(100vw-2rem))]"
              >
                {waiting.map((member) => (
                  <SelectItem
                    key={member.botId}
                    value={member.botId}
                    className="[overflow-wrap:anywhere]"
                  >
                    {memberName(member.botId)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <div className="flex min-w-0 items-center gap-1 text-xs text-chat-foreground">
              {label}
            </div>
          )}
        </div>
      </div>
      <Request
        key={promptKey}
        session={session}
        prompt={prompt}
        scope={scope}
        promptKey={promptKey}
      />
    </div>
  )
}

function Request({
  session,
  prompt,
  scope,
  promptKey
}: {
  session: BotGroupSession
  prompt: BotGroupSession['prompts'][number]
  scope: string
  promptKey: string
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
        memoryKey={promptKey}
        wrapOptions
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
        memoryKey={promptKey}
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
