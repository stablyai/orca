// "Share chat" in a chat's own menu, from its row and its tab: everyone who has the bot, or single people.
import { Check, UserMinus, Users } from 'lucide-react'
import { PersonAvatar } from '@/components/PersonAvatar'
import {
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import type { Bot } from '#shared/bot-types'
import type { BotChatTreeChat } from '#shared/bots/chat-tree/bot-chat-tree'
import { isBotChatSharingReleased } from '#shared/bots/sharing/bot-chat-sharing-release'
import {
  useBotChatShare,
  useBotChatSharePeople,
  useSaveChatShare,
  useTakesChatShares,
  type BotChatSharePerson
} from './use-bot-chat-share'
import { useBotChatOfTab, type ChatTabOfSession } from './use-bot-chat-of-tab'

type MenuKind = 'dropdown' | 'context'

const PARTS = {
  context: {
    Sub: ContextMenuSub,
    Trigger: ContextMenuSubTrigger,
    Content: ContextMenuSubContent,
    Separator: ContextMenuSeparator
  },
  dropdown: {
    Sub: DropdownMenuSub,
    Trigger: DropdownMenuSubTrigger,
    Content: DropdownMenuSubContent,
    Separator: DropdownMenuSeparator
  }
}

function ShareRow({
  kind,
  lead,
  label,
  detail,
  checked,
  onToggle
}: {
  kind: MenuKind
  lead: React.ReactNode
  label: string
  detail?: string
  checked: boolean
  onToggle: () => void
}): React.JSX.Element {
  const Item = kind === 'context' ? ContextMenuItem : DropdownMenuItem
  return (
    <Item
      role="menuitemcheckbox"
      aria-checked={checked}
      onSelect={(event) => {
        // Stays open, to tick several people.
        event.preventDefault()
        onToggle()
      }}
    >
      {lead}
      <span className="min-w-0 flex-1">
        <span className="block truncate">{label}</span>
        {detail ? (
          <span className="block truncate text-2xs text-muted-foreground">{detail}</span>
        ) : null}
      </span>
      {checked ? <Check className="ml-auto" /> : null}
    </Item>
  )
}

function ShareList({
  bot,
  chat,
  kind,
  people
}: {
  bot: Bot
  chat: BotChatTreeChat
  kind: MenuKind
  people: readonly BotChatSharePerson[]
}): React.JSX.Element {
  const t = useTranslate()
  const { Separator } = PARTS[kind]
  const { share, toggleEveryone, toggle } = useBotChatShare(bot, chat, people)
  return (
    <>
      <ShareRow
        kind={kind}
        lead={
          <span className="flex size-5 shrink-0 items-center justify-center">
            <Users className="size-3.5" />
          </span>
        }
        label={t('bots.chatShare.everyone', 'Everyone who has {{name}}', { name: bot.name })}
        checked={share.everyone}
        onToggle={toggleEveryone}
      />
      <Separator />
      <div className="scrollbar-sleek max-h-[15rem] overflow-y-auto">
        {people.map(({ accountId, label, name, email }) => (
          <ShareRow
            key={accountId}
            kind={kind}
            lead={<PersonAvatar name={name} className="size-5" />}
            label={label}
            detail={email}
            checked={share.everyone || share.accountIds.includes(accountId)}
            onToggle={() => toggle(accountId)}
          />
        ))}
      </div>
      <Separator />
      <p className="px-2 py-1 text-xs leading-4 text-muted-foreground">
        {t('bots.chatShare.note', 'They can read all of it and write in it.')}
      </p>
    </>
  )
}

type ChatShareMenuProps = { bot: Bot; chat: BotChatTreeChat; kind: MenuKind }

/** Nothing where this person can't share this chat. */
export function BotChatShareMenu(props: ChatShareMenuProps): React.JSX.Element | null {
  if (!isBotChatSharingReleased()) {
    return null
  }
  // Only the bot's owner can end somebody else's sharing, and adds nobody to it.
  const { bot, chat } = props
  return !bot.shareViewer && chat.person && chat.sharedWith ? (
    <StopSharingItem {...props} />
  ) : (
    <ReleasedShareMenu {...props} />
  )
}

function StopSharingItem({ bot, chat, kind }: ChatShareMenuProps): React.JSX.Element | null {
  const t = useTranslate()
  const save = useSaveChatShare(bot, chat)
  const takes = useTakesChatShares(bot)
  if (!takes) {
    return null
  }
  const Item = kind === 'context' ? ContextMenuItem : DropdownMenuItem
  return (
    <Item onSelect={() => save({ everyone: false, accountIds: [] })}>
      <UserMinus className="size-3.5" />
      {t('bots.share.stopSharing', 'Stop sharing')}
    </Item>
  )
}

function ReleasedShareMenu({ bot, chat, kind }: ChatShareMenuProps): React.JSX.Element | null {
  const t = useTranslate()
  const people = useBotChatSharePeople(bot, chat)
  if (!people) {
    return null
  }
  const { Sub, Trigger, Content } = PARTS[kind]
  return (
    <Sub>
      <Trigger>
        <Users className="size-3.5" />
        {t('bots.chatShare.share', 'Share chat')}
      </Trigger>
      <Content className="w-60">
        <ShareList bot={bot} chat={chat} kind={kind} people={people} />
      </Content>
    </Sub>
  )
}

/** The same in the chat's tab menu. */
export function BotChatTabShareMenu(tab: ChatTabOfSession): React.JSX.Element | null {
  return isBotChatSharingReleased() ? <ReleasedTabShareMenu {...tab} /> : null
}

function ReleasedTabShareMenu(tab: ChatTabOfSession): React.JSX.Element | null {
  const { bot, chat } = useBotChatOfTab(tab)
  return bot && chat ? <BotChatShareMenu bot={bot} chat={chat} kind="context" /> : null
}
