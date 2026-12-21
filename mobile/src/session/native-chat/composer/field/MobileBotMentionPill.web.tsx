import type { CSSProperties } from 'react'
import { Image as ImageIcon } from 'lucide-react-native'
import { botChatIdLabel } from '../../../../../../src/shared/bots/bot-mention-context'
import { botInitial } from '../../../../../../src/shared/bots/bot-avatar-fallback'
import { MobileBotAvatar } from '../../../../bots/MobileBotAvatar'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { radii, type MobilePalette } from '../../../../theme/mobile-theme'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import type { MentionBots } from '../menus/use-mobile-native-chat-mention-bots'
import { IMAGE_REFERENCE_NODE } from './mobile-bot-prompt-document.web'

const AVATAR_SIZE = 14

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

const pillStyle = (colors: MobilePalette, selected: boolean, dashed = false): CSSProperties => ({
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  maxWidth: '100%',
  boxSizing: 'border-box',
  height: 20,
  padding: '0 6px',
  verticalAlign: 'text-bottom',
  borderRadius: radii.pill,
  border: `1px ${dashed ? 'dashed' : 'solid'} ${selected ? colors.accentBlue : colors.borderSubtle}`,
  boxShadow: selected ? `0 0 0 1px ${colors.accentBlue}` : undefined,
  backgroundColor: colors.bgRaised,
  color: colors.textMuted,
  fontSize: 13,
  lineHeight: '18px',
  fontWeight: 500,
  whiteSpace: 'nowrap',
  userSelect: 'none'
})

/** A prompt node's pill: an attached photo's `[Image #N]`, else a picked bot. */
export function MobilePromptPill({
  pill: { kind, attrs, selected },
  bots
}: {
  pill: { kind: string; attrs: Readonly<Record<string, unknown>>; selected: boolean }
  bots: MentionBots | undefined
}) {
  return kind === IMAGE_REFERENCE_NODE ? (
    <MobileImageReferencePill number={attrs.number} selected={selected} />
  ) : (
    <MobileBotMentionPill attrs={attrs} selected={selected} bots={bots} />
  )
}

/** An attached photo's `[Image #N]` in the field, named as its thumbnail is numbered. */
export function MobileImageReferencePill({
  number,
  selected
}: {
  number: unknown
  selected: boolean
}) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const label = t('chat.composerAttachments.imageNumber', 'Image #{{number}}', {
    number: String(number)
  })
  return (
    <span role="img" aria-label={label} title={label} style={pillStyle(colors, selected)}>
      <span aria-hidden style={{ display: 'inline-flex', flexShrink: 0 }}>
        <ImageIcon size={AVATAR_SIZE} color={colors.textMuted} strokeWidth={2} />
      </span>
      <span aria-hidden>{label}</span>
    </span>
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
  const id = text(attrs.id)
  const chatId = text(attrs.chatId)
  // The listed bots are this host's own; one on another computer is never one of them.
  const local = !text(attrs.server) && !text(attrs.client)
  const row = local ? bots?.bots.find((bot) => bot.id === id) : undefined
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
      style={pillStyle(colors, selected, paused)}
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
