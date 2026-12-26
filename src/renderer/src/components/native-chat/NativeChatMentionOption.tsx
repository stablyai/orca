import type { ContextType } from 'react'
import { translate } from '@/i18n/i18n'
import { FilenameFirstPath } from '@/components/file-actions/file-path-cursor-tooltip'
import { FileTypeIcon, FolderIcon } from '@/components/icons/FileTypeIcon'
import { isFolderPath } from '../../../../shared/quick-open/quick-open-folder-paths'
import { cn } from '@/lib/class-names'
import type {
  NativeChatMentionHit,
  NativeChatRoomMemberMatch
} from '../../../../shared/native-chat/input/native-chat-room-mentions'
import {
  nativeChatMentionValue,
  type NativeChatRoomMention
} from './composer/native-chat-composer-types'
import type { NativeChatMentionChat } from './native-chat-mention-chats'
import type { NativeChatRoomContext } from './native-chat-room-context'
import type { NativeChatChatNameMatch } from './composer/pickers/native-chat-mention-chat-search'

function Highlighted({
  text,
  hits,
  muted = false
}: {
  text: string
  hits: readonly NativeChatMentionHit[] | undefined
  /** A paused row's hit stays muted, so only pickable rows read as active. */
  muted?: boolean
}): React.JSX.Element {
  if (!hits || hits.length === 0) {
    return <>{text}</>
  }
  const parts: React.ReactNode[] = []
  let at = 0
  for (const hit of [...hits].sort((a, b) => a.start - b.start)) {
    if (hit.start < at) {
      continue
    }
    parts.push(text.slice(at, hit.start))
    parts.push(
      <strong key={hit.start} className={cn('font-semibold', !muted && 'text-foreground')}>
        {text.slice(hit.start, hit.start + hit.length)}
      </strong>
    )
    at = hit.start + hit.length
  }
  parts.push(text.slice(at))
  return <>{parts}</>
}

/** One `@` menu row for a bot's chat found by its name: the bot's picture, then "Bot › Chat". */
function ChatNameOption({
  match,
  mentions
}: {
  match: NativeChatChatNameMatch<NativeChatMentionChat>
  mentions: readonly NativeChatRoomMention[] | undefined
}): React.JSX.Element {
  return (
    <>
      {mentions?.find((mention) => mention.id === match.botId)?.icon}
      <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
        <span className="min-w-0 truncate">
          <span className="text-muted-foreground">{match.botName} › </span>
          <Highlighted text={match.chat.title} hits={match.hits} />
        </span>
        {match.chat.time ? (
          <span className="ml-auto shrink-0 text-2xs text-muted-foreground">{match.chat.time}</span>
        ) : null}
      </span>
    </>
  )
}

/** One `@` menu row: a bot's chat or a room member (a bot) by name, or else a workspace file or folder. A paused
 *  member is muted, never faded, so its name stays readable. */
export function NativeChatMentionOption({
  value,
  member,
  match,
  chat
}: {
  value: string
  member: NativeChatRoomMention | undefined
  match?: NativeChatRoomMemberMatch
  chat?: React.ComponentProps<typeof ChatNameOption>
}): React.JSX.Element {
  if (chat) {
    return <ChatNameOption {...chat} />
  }
  if (member) {
    const paused = Boolean(member.unavailable)
    return (
      <>
        {member.icon}
        <span
          className={cn(
            'flex min-w-0 flex-1 items-baseline gap-1.5',
            (member.unavailable || member.dimmed) && 'opacity-50'
          )}
        >
          <span
            className={cn(
              'min-w-0 truncate',
              (member.host || member.noteIcon || member.note) && 'max-w-[60%]'
            )}
          >
            <Highlighted text={member.name} hits={match?.nameHits} muted={paused} />
          </span>
          {member.host ? (
            <span className="flex max-w-[55%] min-w-0 shrink-0 self-center">{member.host}</span>
          ) : null}
          {member.noteIcon ? (
            <span className="flex shrink-0 self-center">{member.noteIcon}</span>
          ) : null}
          {member.note ? (
            <span
              title={member.note}
              className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
            >
              {member.note}
            </span>
          ) : null}
        </span>
        {member.unavailable ? (
          <span className="shrink-0 text-2xs text-muted-foreground">{member.unavailable}</span>
        ) : null}
      </>
    )
  }
  const iconClass = 'mt-0.5 size-3.5 shrink-0 text-muted-foreground'
  return (
    <>
      {isFolderPath(value) ? (
        <FolderIcon folderPath={value.slice(0, -1)} open={false} className={iconClass} />
      ) : (
        <FileTypeIcon filePath={value} className={iconClass} />
      )}
      <FilenameFirstPath path={value} />
    </>
  )
}

/** Matching members `@` shows but can't pick (a paused bot), after the pickable ones. */
export function NativeChatUnavailableMentions({
  room
}: {
  room: {
    mentions: readonly NativeChatRoomMention[]
    unavailable: readonly string[]
    matches?: readonly NativeChatRoomMemberMatch[]
  } | null
}): React.JSX.Element | null {
  if (!room) {
    return null
  }
  return (
    <>
      {room.unavailable.map((value) => (
        <div
          key={value}
          role="option"
          aria-selected={false}
          title={nativeChatMentionTitle(value, room.mentions)}
          aria-disabled
          className="flex w-full items-center gap-2 px-2 py-1.5 text-sm"
        >
          <NativeChatMentionOption
            value={value}
            member={room.mentions.find((mention) => nativeChatMentionValue(mention) === value)}
            match={room.matches?.find((match) => match.value === value)}
          />
        </div>
      ))}
    </>
  )
}

/** A row's hover title: its full name, and what it is for, which the row itself leaves out. */
export function nativeChatMentionTitle(
  value: string,
  mentions: readonly NativeChatRoomMention[] | undefined,
  chats?: readonly NativeChatChatNameMatch<NativeChatMentionChat>[]
): string {
  const chat = chats?.find((match) => match.value === value)
  if (chat) {
    return `${chat.botName} › ${chat.chat.title}`
  }
  const member = mentions?.find((mention) => nativeChatMentionValue(mention) === value)
  return member?.detail ? `${member.name} — ${member.detail}` : (member?.name ?? value)
}

/** The `@` menu's line when nothing matches: in a room, the query no bot matched. */
export function nativeChatMentionEmptyText(inRoom: boolean, query = ''): string {
  const trimmed = query.trim()
  if (!inRoom) {
    return translate('components.native-chat.composer.noFiles', 'No matching files')
  }
  return trimmed
    ? translate('components.native-chat.composer.noBotsMatch', 'No bots match "{{query}}"', {
        query: trimmed
      })
    : translate('components.native-chat.composer.noBots', 'No bots')
}

/** What the polite live region says about the `@` rows: pickable bots, and files when listed. */
export function nativeChatMentionCountText(bots: number, files: number | null): string {
  const botText =
    bots === 0
      ? translate('components.native-chat.composer.noBots', 'No bots')
      : translate('components.native-chat.composer.botCount', '{{count}} bots', {
          count: bots,
          defaultValue_one: '{{count}} bot'
        })
  return files
    ? `${botText}, ${translate('components.native-chat.composer.fileCount', '{{count}} files', {
        count: files,
        defaultValue_one: '{{count}} file'
      })}`
    : botText
}

export function nativeChatMentionAnnouncement(
  withFiles: boolean | undefined,
  bots: number,
  fileCount: number,
  statusText: string | null,
  pending: boolean,
  chats = 0
): string {
  const chatText =
    chats > 0
      ? translate('components.native-chat.composer.chatCount', '{{count}} chats', {
          count: chats,
          defaultValue_one: '{{count}} chat'
        })
      : null
  return withFiles !== undefined
    ? [
        nativeChatMentionCountText(bots, withFiles ? fileCount : null),
        chatText,
        pending ? statusText : null
      ]
        .filter(Boolean)
        .join('. ')
    : (statusText ?? '')
}

export function groupNativeChatMentionValues(
  files: readonly string[],
  room: ContextType<typeof NativeChatRoomContext>
) {
  const botValues = new Set(room?.mentions.map(nativeChatMentionValue))
  const agentValues = new Set(room?.agents?.map(nativeChatMentionValue))
  const leading = (from: number, matches: (value: string) => boolean) => {
    const end = files.findIndex((value, index) => index >= from && !matches(value))
    return (end === -1 ? files.length : end) - from
  }
  const bots = leading(0, (value) => botValues.has(value))
  const agentCount = leading(bots, (value) => agentValues.has(value))
  const listed = bots + agentCount
  // Chats found by their name come after the bots and agents, before the files.
  const chatValues = new Set(room?.chatMatches?.map((chat) => chat.value))
  const chatCount = leading(listed, (value) => chatValues.has(value))
  const fileCount = files.length - listed - chatCount
  return { bots, agentCount, listed, chatCount, fileCount }
}
