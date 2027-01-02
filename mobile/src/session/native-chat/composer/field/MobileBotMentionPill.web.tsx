import { memo, useSyncExternalStore, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { Image as ImageIcon, Server } from 'lucide-react-native'
import { BOT_NEW_CHAT_MENTION_ID, botChatIdLabel } from '#shared/bots/turns/bot-mention-context'
import { botInitial } from '#shared/bots/avatars/bot-avatar-fallback'
import {
  deriveBotMentionHostBadge,
  shouldShowBotMentionChipHost
} from '#shared/bots/chats/bot-mention-targets'
import { MobileBotAvatar } from '../../../../bots/avatars/MobileBotAvatar'
import { MiddleEllipsisText } from '../../../../components/text/MiddleEllipsisText.web'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { radii, type MobilePalette } from '../../../../theme/mobile-theme'
import type { MentionBots } from '../menus/use-mobile-native-chat-mention-bots'
import { IMAGE_REFERENCE_NODE, type createBotPillViews } from './mobile-bot-prompt-document.web'

const AVATAR_SIZE = 14
const HOST_ICON_SIZE = 12
const SUPPORTS_CALC_SIZE =
  typeof CSS !== 'undefined' &&
  typeof CSS.supports === 'function' &&
  CSS.supports('min-width', 'calc-size(max-content, min(size, 8ch + 1em))')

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
const MobileImageReferencePill = memo(function MobileImageReferencePill({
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
  const hasRemoteHost = Boolean((server || client) && row?.hostLabel)
  const hostBadge = shouldShowBotMentionChipHost(name, hasRemoteHost, bots?.collidingNames)
    ? deriveBotMentionHostBadge({
        isRemoteHost: hasRemoteHost,
        hostLabel: row?.hostLabel,
        hostOffline: row?.hostOffline
      })
    : null
  const displayName = hostBadge
    ? t('bots.chat.mentionNameOnHost', '{{name}} on {{host}}', { name, host: hostBadge.label })
    : name
  const detail = chatId
    ? `› ${chatId === BOT_NEW_CHAT_MENTION_ID ? t('bots.chats.untitled', 'New chat') : botChatIdLabel(chatId)}`
    : ''
  const paused = row?.paused === true
  const label = [displayName, detail, paused ? t('bots.chat.mentionPaused', 'Paused') : '']
    .filter(Boolean)
    .join(' ')
  const nameStyle: CSSProperties = hostBadge
    ? {
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        ...(SUPPORTS_CALC_SIZE
          ? { flexShrink: 1000, minWidth: 'calc-size(max-content, min(size, 8ch + 1em))' }
          : name.length > 8
            ? { flexShrink: 1000, minWidth: '8ch' }
            : { flexShrink: 0 })
      }
    : { overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }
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
      <span aria-hidden style={nameStyle}>
        {detail ? `${name} ${detail}` : name}
      </span>
      {hostBadge ? (
        <span
          aria-hidden
          data-mobile-bot-mention-host={hostBadge.label}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            flex: '0 1 auto',
            minWidth: 0,
            fontWeight: 400
          }}
        >
          <span aria-hidden style={{ display: 'inline-flex', flexShrink: 0 }}>
            <Server size={HOST_ICON_SIZE} color={colors.textMuted} strokeWidth={2} />
          </span>
          {/* Hidden sizer holds full host width so inline-flex pills never shrink-loop on ellipsis. */}
          <span
            style={{
              display: 'inline-grid',
              gridTemplateColumns: 'minmax(0, 1fr)',
              minWidth: 0,
              maxWidth: '100%',
              alignItems: 'center'
            }}
          >
            <span
              aria-hidden
              style={{
                gridArea: '1 / 1',
                minWidth: 0,
                visibility: 'hidden',
                height: 0,
                overflow: 'hidden',
                whiteSpace: 'pre',
                pointerEvents: 'none',
                fontSize: 13,
                fontWeight: 400
              }}
            >
              {hostBadge.label}
            </span>
            <span style={{ gridArea: '1 / 1', display: 'flex', minWidth: 0, overflow: 'hidden' }}>
              <MiddleEllipsisText
                text={hostBadge.label}
                style={{
                  flex: 1,
                  minWidth: 0,
                  color: colors.textMuted,
                  fontFamily: 'inherit',
                  fontSize: 13,
                  lineHeight: 18,
                  fontWeight: '400'
                }}
              />
            </span>
          </span>
        </span>
      ) : null}
    </span>
  )
})
