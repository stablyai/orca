// Runs in: a new conversation each time, the bot's Chat, or one of its other chats (`--runs-in chat:<id>`).
import { useMemo } from 'react'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import type { AutomationBotTarget } from '../../../../../shared/automations/automation-definition'
import type { Bot } from '../../../../../shared/bot-types'
import {
  requestBotMentionChats,
  useBotMentionChatsReads,
  useBotMentionChatsWatch
} from '@/components/bots/bot-mention-chats-read'
import { AUTOMATION_EDITOR_SECTION_LABEL_CLASS, Field } from '../automation-page-parts'
import { botTargetChatTitle } from './automation-bot-runs-in-chat'
import {
  botRunsInChats,
  botRunsInChoice,
  savedBotChatState,
  withBotRunsInChoice
} from './automation-bot-runs-in-choice'

const MENU_NOTE = 'px-2 py-1.5 text-xs text-muted-foreground'

type Chat = NonNullable<AutomationBotTarget['chat']>

export function AutomationBotRunsInField({
  target,
  savedChat,
  bot,
  chatLabel,
  onChange
}: {
  target: AutomationBotTarget
  /** The chat its runs continue as saved, when editing one. */
  savedChat?: AutomationBotTarget['chat']
  bot: Pick<Bot, 'id' | 'hostId' | 'name'> | null
  /** "<bot>'s Chat". */
  chatLabel: string
  onChange: (target: AutomationBotTarget) => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const hostId = bot?.hostId
  const botId = bot?.id
  const refs = useMemo(() => (hostId && botId ? [{ hostId, id: botId }] : []), [hostId, botId])
  useBotMentionChatsWatch(refs, null)
  const readOf = useBotMentionChatsReads(null)
  const ref = refs[0]
  const read = ref ? readOf(ref) : null
  const rows = read?.status === 'ready' ? read.rows : null
  const chats = rows ? botRunsInChats(rows) : []
  const saved = target.chat
  const savedState = saved ? savedBotChatState(saved, rows) : null
  const unavailable = savedState === 'gone' || savedState === 'closed'
  const listed = (chat: Chat): boolean => chats.some((row) => row.id === chat.sessionId)
  // The chosen chat stays offered even once gone; the saved one too, to go back to, while the list
  // can't show it but it may still take runs (a group room seat, another host's chat).
  const unlisted = [saved, savedChat].filter(
    (chat, index, all): chat is Chat =>
      chat !== undefined &&
      !listed(chat) &&
      all.findIndex((other) => other?.sessionId === chat.sessionId) === index &&
      (chat === saved || savedBotChatState(chat, rows) === 'unknown')
  )
  const unlistedLabel = (chat: Chat): string => {
    const title = botTargetChatTitle(chat)
    switch (savedBotChatState(chat, rows)) {
      case 'gone':
        return t('automations.botTarget.runsInChatDeleted', '{{title}} (deleted)', { title })
      case 'closed':
        return t('automations.botTarget.runsInChatClosed', '{{title}} (closed)', { title })
      case 'open':
      case 'unknown':
        return title
    }
  }
  const label = t('automations.botTarget.runsIn', 'Runs in')
  return (
    <Field labelClassName={AUTOMATION_EDITOR_SECTION_LABEL_CLASS} label={label}>
      <Select
        value={botRunsInChoice(target)}
        onValueChange={(next) => onChange(withBotRunsInChoice(target, next, rows ?? [], savedChat))}
        onOpenChange={(open) => {
          // Opening the menu again is the retry for a read that failed.
          if (open && ref && read?.status === 'error') {
            requestBotMentionChats(ref, null)
          }
        }}
      >
        <SelectTrigger aria-label={label} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper" side="bottom" align="start" sideOffset={4}>
          <SelectItem value="new">
            {t('automations.botTarget.runsInNew', 'A new conversation each time')}
          </SelectItem>
          <SelectItem value="chat">{chatLabel}</SelectItem>
          {bot || unlisted.length > 0 ? (
            <>
              <SelectSeparator />
              <SelectGroup>
                <SelectLabel>
                  {t('automations.botTarget.runsInOtherChats', 'Another chat')}
                </SelectLabel>
                {unlisted.map((chat) => (
                  <SelectItem
                    key={chat.sessionId}
                    value={botRunsInChoice({ runsIn: 'chat', chat })}
                  >
                    {unlistedLabel(chat)}
                  </SelectItem>
                ))}
                {chats.map((row) => (
                  <SelectItem
                    key={row.id}
                    value={botRunsInChoice({ runsIn: 'chat', chat: { sessionId: row.id } })}
                    description={
                      row.lastActivityAt > 0
                        ? formatUiShortTimeAgo(row.lastActivityAt, intlLocale)
                        : undefined
                    }
                  >
                    {botTargetChatTitle({ sessionId: row.id, title: row.title ?? undefined })}
                  </SelectItem>
                ))}
                {!bot ? null : read === null || read.status === 'loading' ? (
                  <div className={MENU_NOTE}>
                    {t('automations.botTarget.runsInChatsLoading', 'Loading chats…')}
                  </div>
                ) : read.status === 'error' ? (
                  <div className={MENU_NOTE}>
                    {t(
                      'automations.botTarget.runsInChatsReadFailed',
                      "Couldn't read {{name}}'s chats.",
                      {
                        name: bot.name
                      }
                    )}
                  </div>
                ) : chats.length === 0 ? (
                  <div className={MENU_NOTE}>
                    {t('automations.botTarget.runsInNoOtherChats', 'No other open chats')}
                  </div>
                ) : null}
              </SelectGroup>
            </>
          ) : null}
        </SelectContent>
      </Select>
      {saved && unavailable ? (
        // A chat Orca picked falls back to the bot's Chat; one a person picked fails its runs.
        <p
          className={
            saved.homeIfGone ? 'text-xs text-muted-foreground' : 'text-xs text-destructive'
          }
        >
          {saved.homeIfGone
            ? t(
                'automations.botTarget.runsInChatGoneHome',
                'This chat is no longer available, so runs go to {{name}} instead.',
                { name: chatLabel }
              )
            : savedState === 'gone'
              ? t(
                  'automations.botTarget.runsInChatGoneHelp',
                  'This chat was deleted, so its runs fail. Pick another chat.'
                )
              : t(
                  'automations.botTarget.runsInChatClosedHelp',
                  "This chat doesn't take messages now, so its runs fail until it reopens."
                )}
        </p>
      ) : null}
    </Field>
  )
}
