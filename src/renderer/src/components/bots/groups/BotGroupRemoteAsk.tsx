import { LoaderCircle } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import type { BotGroupRemoteAsk as RemoteAsk } from '../../../../../shared/bots/groups/bot-group'
import { botGroupRemoteAskLines } from '../../../../../shared/bots/groups/bot-group-remote-ask-lines'
import { quietBotAnswer } from '../../../../../shared/bot-quiet-result'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { NativeChatMarkdown } from '../../native-chat/markdown/NativeChatMarkdown'
import { BotAvatar } from '../avatars/BotAvatar'

export type RemoteHeaderProfile = Pick<
  RemoteAsk,
  'name' | 'avatar' | 'avatarColor' | 'avatarOutfit'
>

/** A bot on another computer, asked by mail: its answer as text when it arrives, else where the
 *  question stands. No live work, tools or approvals show here; they stay on that computer. */
export function BotGroupRemoteAsk({
  ask,
  profile = ask,
  children
}: {
  ask: RemoteAsk
  profile?: RemoteHeaderProfile
  /** What it replies to, over its name. */
  children?: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  useUiLanguageRevision()
  const { answer, status, problem, detail, shortened } = botGroupRemoteAskLines(ask, t)
  // A bot's answer, as on the phone: a quiet result never draws its marker.
  const quiet =
    answer === null
      ? null
      : quietBotAnswer(answer, {
          botAnswer: true,
          streaming: false,
          inAutomationTurn: false,
          inActingTurn: false
        })
  return (
    <section
      data-group-remote-ask={ask.requestId}
      data-group-bot={`${ask.environmentId}:${ask.botId}`}
      className="space-y-2"
    >
      {children}
      <div className="flex min-w-0 items-center gap-2">
        <BotAvatar
          bot={{
            id: ask.botId,
            hostId: toRuntimeExecutionHostId(ask.environmentId),
            name: profile.name,
            avatar: profile.avatar,
            avatarColor: profile.avatarColor,
            avatarOutfit: profile.avatarOutfit
          }}
          className="size-6 shrink-0 rounded-md text-xs"
        />
        {/* The name gives way first: the status is short and says where the question stands. */}
        <span
          title={profile.name}
          className="min-w-12 shrink truncate text-sm font-medium text-chat-foreground"
        >
          {profile.name}
        </span>
        {ask.state === 'sending' && answer === null && !ask.reply && !ask.stopped ? (
          <LoaderCircle
            aria-hidden
            className="size-3 shrink-0 animate-spin text-chat-foreground-faint"
          />
        ) : null}
        <span
          // Present in every state, so a live change to a problem is announced.
          role="status"
          title={status}
          className={
            problem
              ? 'max-w-[70%] shrink-0 truncate text-xs text-chat-warning'
              : 'max-w-[70%] shrink-0 truncate text-xs text-chat-foreground-faint'
          }
        >
          {status}
        </span>
      </div>
      {detail ? (
        <p className="text-xs text-chat-foreground-faint [overflow-wrap:anywhere]">{detail}</p>
      ) : null}
      {quiet?.words ? (
        <NativeChatMarkdown
          content={quiet.words}
          variant="document"
          className="text-sm text-chat-foreground"
        />
      ) : null}
      {quiet?.nothingToReport ? (
        <p className="text-sm leading-(--chat-prose-line-height) text-chat-foreground-faint">
          {t('bots.chat.nothingToReport', 'Nothing to report')}
        </p>
      ) : null}
      {shortened ? (
        <p className="text-xs text-chat-foreground-faint [overflow-wrap:anywhere]">{shortened}</p>
      ) : null}
    </section>
  )
}
