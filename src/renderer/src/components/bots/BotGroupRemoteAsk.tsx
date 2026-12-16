import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import type { BotGroupRemoteAsk as RemoteAsk } from '../../../../shared/bots/bot-group'
import { botGroupRemoteAskLines } from '../../../../shared/bots/bot-group-remote-ask-lines'
import { quietBotAnswer } from '../../../../shared/bot-quiet-result'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { NativeChatMarkdown } from '../native-chat/markdown/NativeChatMarkdown'
import { BotAvatar } from './BotAvatar'

/** A bot on another computer, asked by mail: its answer as text when it arrives, else where the
 *  question stands. No live work, tools or approvals show here; they stay on that computer. */
export function BotGroupRemoteAsk({ ask }: { ask: RemoteAsk }): React.JSX.Element {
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
      <div className="flex min-w-0 items-center gap-2">
        <BotAvatar
          bot={{
            id: ask.botId,
            hostId: toRuntimeExecutionHostId(ask.environmentId),
            name: ask.name,
            avatar: ask.avatar,
            avatarColor: ask.avatarColor,
            avatarOutfit: ask.avatarOutfit
          }}
          className="size-6 shrink-0 rounded-md text-xs"
        />
        <div className="flex min-w-0 flex-wrap items-center gap-x-2">
          <span title={ask.name} className="truncate text-sm font-medium text-chat-foreground">
            {ask.name}
          </span>
          <span
            role="status"
            className={`flex min-w-0 items-center gap-1.5 text-xs [overflow-wrap:anywhere] ${problem ? 'text-chat-warning' : 'text-chat-foreground-faint'}`}
          >
            {ask.state === 'sending' && answer === null && !ask.reply && !ask.stopped ? (
              <LoadingSpinner className="size-3" />
            ) : null}
            {status}
          </span>
        </div>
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
        <p className="text-xs text-chat-foreground-faint">
          {t('bots.chat.nothingToReport', 'Nothing to report')}
        </p>
      ) : null}
      {shortened ? (
        <p className="text-xs text-chat-foreground-faint [overflow-wrap:anywhere]">{shortened}</p>
      ) : null}
    </section>
  )
}
