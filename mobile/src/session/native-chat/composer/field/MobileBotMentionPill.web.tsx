import { memo, useSyncExternalStore, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { Image as ImageIcon } from 'lucide-react-native'
import { botChatIdLabel } from '../../../../../../src/shared/bots/turns/bot-mention-context'
import { botInitial } from '../../../../../../src/shared/bots/avatars/bot-avatar-fallback'
import { MobileBotAvatar } from '../../../../bots/avatars/MobileBotAvatar'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { radii, type MobilePalette } from '../../../../theme/mobile-theme'
import type { MentionBots } from '../menus/use-mobile-native-chat-mention-bots'
import { IMAGE_REFERENCE_NODE, type createBotPillViews } from './mobile-bot-prompt-document.web'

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

/** Subscribes to mounted prompt pill node views and portals each memoized pill into its DOM node. */
export const MobilePromptPillPortals = memo(function MobilePromptPillPortals({
  pills,
  bots,
  colors
}: {
  pills: ReturnType<typeof createBotPillViews>
  bots: MentionBots | undefined
  colors: MobilePalette
}) {
  const pillViews = useSyncExternalStore(pills.subscribe, pills.read, pills.read)
  const t = useMobileTranslation()
  return pillViews.map((p) =>
    createPortal(
      <MobilePromptPill
        pill={p}
        bots={p.kind === IMAGE_REFERENCE_NODE ? undefined : bots}
        colors={colors}
        t={t}
      />,
      p.dom,
      p.key
    )
  )
})

/** A prompt node's pill: an attached photo's `[Image #N]`, else a picked bot. */
export const MobilePromptPill = memo(function MobilePromptPill({
  pill: { kind, attrs, selected },
  bots,
  colors,
  t
}: {
  pill: { kind: string; attrs: Readonly<Record<string, unknown>>; selected: boolean }
  bots: MentionBots | undefined
  colors: MobilePalette
  t: Translate
}) {
  return kind === IMAGE_REFERENCE_NODE ? (
    <MobileImageReferencePill number={attrs.number} selected={selected} colors={colors} t={t} />
  ) : (
    <MobileBotMentionPill attrs={attrs} selected={selected} bots={bots} colors={colors} t={t} />
  )
})

/** An attached photo's `[Image #N]` in the field, named as its thumbnail is numbered. */
export const MobileImageReferencePill = memo(function MobileImageReferencePill({
  number,
  selected,
  colors,
  t
}: {
  number: unknown
  selected: boolean
  colors: MobilePalette
  t: Translate
}) {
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
})

/** A picked bot in the field: its picture and current name, and its chat when one was picked. The
 *  token stays as picked; a bot this host doesn't list shows the picked name and its initial. */
export const MobileBotMentionPill = memo(function MobileBotMentionPill({
  attrs,
  selected,
  bots,
  colors,
  t
}: {
  attrs: Readonly<Record<string, unknown>>
  selected: boolean
  bots: MentionBots | undefined
  colors: MobilePalette
  t: Translate
}) {
  const id = text(attrs.id)
  const chatId = text(attrs.chatId)
  const server = text(attrs.server) || undefined
  const client = text(attrs.client) || undefined
  const row = bots?.findPillBot
    ? bots.findPillBot(id, server, client)
    : !server && !client
      ? bots?.bots.find((bot) => bot.id === id && !bot.server && !bot.client)
      : undefined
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
})
