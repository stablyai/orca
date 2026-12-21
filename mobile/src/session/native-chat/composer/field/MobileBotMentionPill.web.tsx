import { botChatIdLabel } from '../../../../../../src/shared/bots/bot-mention-context'
import { botInitial } from '../../../../../../src/shared/bots/bot-avatar-fallback'
import { MobileBotAvatar } from '../../../../bots/MobileBotAvatar'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { radii } from '../../../../theme/mobile-theme'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import type { MentionBots } from '../menus/use-mobile-native-chat-mention-bots'

const AVATAR_SIZE = 14

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

export function findMentionBotForPill(
  bots: MentionBots['bots'] | undefined,
  attrs: Readonly<Record<string, unknown>>
) {
  const id = text(attrs.id)
  const server = text(attrs.server)
  const client = text(attrs.client)
  return bots?.find(
    (bot) => bot.id === id && (bot.server ?? '') === server && (bot.client ?? '') === client
  )
}

/** A picked bot in the field: its picture and current name, and its chat when one was picked. The
 *  token stays as picked; a bot this host doesn't list shows the picked name and its initial. */
export function MobileBotMentionPill({
  attrs,
  selected,
  bots
}: {
  attrs: Readonly<Record<string, unknown>>
  selected: boolean
  bots: MentionBots | undefined
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const chatId = text(attrs.chatId)
  const row = findMentionBotForPill(bots?.bots, attrs)
  const name = row?.name ?? text(attrs.name)
  const detail = chatId ? `› ${botChatIdLabel(chatId)}` : ''
  const paused = row?.paused === true
  const label = [name, detail, paused ? t('bots.chat.mentionPaused', 'Paused') : '']
    .filter(Boolean)
    .join(' ')
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-bot-state={paused ? 'paused' : undefined}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        maxWidth: '100%',
        boxSizing: 'border-box',
        height: 20,
        padding: '0 6px',
        verticalAlign: 'text-bottom',
        borderRadius: radii.pill,
        border: `1px ${paused ? 'dashed' : 'solid'} ${selected ? colors.accentBlue : colors.borderSubtle}`,
        boxShadow: selected ? `0 0 0 1px ${colors.accentBlue}` : undefined,
        backgroundColor: colors.bgRaised,
        color: colors.textMuted,
        fontSize: 13,
        lineHeight: '18px',
        fontWeight: 500,
        whiteSpace: 'nowrap',
        userSelect: 'none'
      }}
    >
      <span aria-hidden style={{ display: 'inline-flex', flexShrink: 0 }}>
        <MobileBotAvatar
          avatar={row?.avatar ?? { kind: 'text', text: botInitial(name) }}
          size={AVATAR_SIZE}
          circular
        />
      </span>
      <span aria-hidden style={{ overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>
        {detail ? `${name} ${detail}` : name}
      </span>
    </span>
  )
}
