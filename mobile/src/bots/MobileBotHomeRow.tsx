import type React from 'react'
import { StyleSheet } from 'react-native'
import { ChevronDown, ChevronRight } from 'lucide-react-native'
import type { BotSearchRange } from '../../../src/shared/bots/bot-sidebar-search'
import { BoldMatches } from './MobileBotPreviewMatches'
import type { Worktree, WorktreeRowView } from '../worktree/workspace-list/workspace-list-types'
import { formatTimeAgo } from '../worktree/agent-lineage/agent-row-display'
import {
  mobileBotGroupLine,
  mobileBotRowLimitText,
  mobileBotRowLine,
  mobileBotRowLineText,
  mobileBotRowNeedsYou
} from './mobile-bot-row-line'
import { useMobileBotUsageLimitStop } from './use-mobile-bot-usage-limit-stop'
import { triggerMediumImpact } from '../platform/haptics/haptics'
import { Text } from '../ui/components/Text'
import { Icon } from '../ui/icon'
import { MotionSurface, Pressable, View } from '../ui/primitives'
import { pressFillStyle } from '../ui/press'
import { useUiColors } from '../ui/theme/use-ui-colors'
import { AgentSpinner } from '../agents/presentation/AgentSpinner'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { useSharedNow } from '../hooks/use-now'
import { HostContextPill } from '../worktree/row-presentation/HostContextPill'
import { MobileBotFaceStack } from './MobileBotFaceStack'
import { MobileConnectorSourceIcon } from './MobileConnectorSourceIcon'
import {
  MobileBotNeedsYouCount,
  MobileBotRowAvatar,
  MobileBotRowStatus,
  MobileBotUpNextCount
} from './MobileBotRowBadges'
import type { MobileBotGroupRowFacts } from './host-bot-row-facts'

/** The bot's home opens through the same workspace control as every other row. */
export function MobileBotHomeRow({
  item,
  view,
  isReadOnly,
  pairedHostId,
  onPress,
  onLongPress,
  onToggle
}: {
  item: Worktree
  view: WorktreeRowView
  isReadOnly: boolean
  /** The paired computer, whose status feed says which of its sessions stopped on a usage limit. */
  pairedHostId: string | null
  onPress: () => void
  onLongPress?: () => void
  onToggle?: () => void
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const now = useSharedNow(30_000)
  const bot = view.botFacts!
  // The desktop row's line, from its Chat's and threads' agent rows; waits while nothing works. A
  // search that found the bot by what it's for shows that in its place.
  const line = bot.searchPurpose ? null : mobileBotRowLine(bot, item.agents ?? [], now, t)
  // The line's count, so the badge never disagrees with it; a down host's row keeps its last, greyed.
  const needsYou = mobileBotRowNeedsYou(bot.line, item.agents ?? [], now, bot.othersWork)
  // A down server's bot shows only where it runs and that computer's word: its last activity isn't live.
  const down = bot.host?.word !== undefined
  const asking = !down && line?.kind === 'needYouElsewhere'
  // A server's sessions aren't on its paired computer's feed; a search's purpose line keeps its place.
  const feedHost = down || bot.host || bot.searchPurpose ? null : pairedHostId
  const stop = useMobileBotUsageLimitStop(feedHost, bot.workspaceIds, now)
  const limitText = mobileBotRowLimitText(
    stop,
    line,
    { ...bot.line, dot: bot.dot },
    now,
    t,
    intlLocale
  )
  const lineText =
    limitText ??
    (line ? mobileBotRowLineText(line, now, t) : (bot.searchPurpose?.text ?? bot.statusLine))
  // The line names who waits on an access answer, since nothing else on the row says it.
  const preview = down
    ? ''
    : asking && bot.askedForAccess
      ? `${lineText} · ${t('bots.needs.access', '{{person}} asked for access', { person: bot.askedForAccess })}`
      : lineText
  const age =
    !down && !limitText && line?.kind === 'activity' && line.at !== null
      ? formatTimeAgo(line.at, now, t)
      : null
  // The desktop's mark before a thread's label, which leads an activity line.
  const placeSource =
    !down && !limitText && line?.kind === 'activity' ? (line.place?.source ?? null) : null
  const count = view.lineageChildCount ?? 0
  const Chevron = view.lineageCollapsed ? ChevronRight : ChevronDown
  return (
    <MobileBotRowView
      avatar={
        <MobileBotRowAvatar
          avatar={bot.avatar}
          dot={down ? null : bot.dot}
          stopped={!down && limitText !== null}
          size={40}
        />
      }
      title={item.displayName}
      unread={item.unread}
      preview={preview}
      previewBold={down ? undefined : bot.searchPurpose?.ranges}
      asking={asking}
      previewLeading={
        <>
          {bot.host ? (
            <HostContextPill
              hostId={bot.host.id}
              label={bot.host.label}
              healthLabel={bot.host.word}
            />
          ) : null}
          {placeSource ? <MobileConnectorSourceIcon source={placeSource} size={12} /> : null}
        </>
      }
      age={age}
      active={item.isActive}
      dimmed={view.dimmed}
      divider={view.botDivider === true}
      disabled={isReadOnly}
      onPress={onPress}
      onLongPress={onLongPress}
      titleTrailing={
        <>
          {/* The line already says "N need you": the count once. */}
          {needsYou > 0 && !(asking && limitText === null) ? (
            <MobileBotNeedsYouCount count={needsYou} />
          ) : null}
          {bot.upNext ? <MobileBotUpNextCount count={bot.upNext} /> : null}
          {/* Its live chats list under it unfolded, so only a folded bot, or one whose chats this host
              can't list, keeps a chevron; a down host's bot is its row alone. */}
          {!down && (view.lineageCollapsed || (!bot.listsChats && count > 0)) && onToggle ? (
            <Pressable
              onPress={(event) => {
                event.stopPropagation()
                onToggle()
              }}
              accessibilityRole="button"
              accessibilityLabel={
                view.lineageCollapsed
                  ? t('bots.workspaces.show', 'Show {{name}}’s workspaces', {
                      name: item.displayName
                    })
                  : t('bots.workspaces.hide', 'Hide {{name}}’s workspaces', {
                      name: item.displayName
                    })
              }
              accessibilityState={{ expanded: !view.lineageCollapsed }}
              aria-expanded={!view.lineageCollapsed}
              className="-my-3 min-h-11 min-w-11 flex-row items-center justify-end gap-1"
            >
              {view.lineageCollapsed ? (
                // The status of its most urgent live workspace, then how many it has in all.
                <>
                  {bot.foldLive ? <AgentSpinner status={bot.foldLive} /> : null}
                  {count > 0 ? (
                    <Text variant="caption" tone="muted">
                      {count}
                    </Text>
                  ) : null}
                </>
              ) : null}
              <Icon icon={Chevron} size={16} color={colors.mutedForeground} />
            </Pressable>
          ) : null}
        </>
      }
    />
  )
}

/** A group in the Bots list: its members' faces, then the room's newest post. */
export function MobileBotGroupRow({
  item,
  facts,
  isReadOnly,
  divider = false,
  onPress,
  onLongPress
}: {
  item: Worktree
  facts: MobileBotGroupRowFacts
  isReadOnly: boolean
  divider?: boolean
  onPress: () => void
  onLongPress?: () => void
}) {
  const t = useMobileTranslation()
  const now = useSharedNow(30_000)
  const line = mobileBotGroupLine(
    facts.group,
    facts.members.length + (facts.group.remoteMembers?.length ?? 0),
    t
  )
  const down = facts.host?.word !== undefined
  return (
    <MobileBotRowView
      avatar={
        <>
          <MobileBotFaceStack faces={facts.members} slot={40} />
          <MobileBotRowStatus dot={down ? null : facts.dot} />
        </>
      }
      title={item.displayName}
      unread={item.unread}
      preview={down ? '' : line.text}
      accessibilityContext={[facts.host?.label, facts.host?.word].filter(Boolean).join(', ')}
      previewLeading={
        facts.host ? (
          <HostContextPill
            hostId={facts.host.id}
            label={facts.host.label}
            healthLabel={facts.host.word}
          />
        ) : null
      }
      age={down || line.at === null ? null : formatTimeAgo(line.at, now, t)}
      active={item.isActive}
      dimmed={down}
      divider={divider}
      disabled={isReadOnly}
      onPress={onPress}
      onLongPress={
        onLongPress
          ? () => {
              triggerMediumImpact()
              onLongPress()
            }
          : undefined
      }
    />
  )
}

/** The Bots list's row, a bot's or a group's: picture, name, then its newest line and how long ago. */
export function MobileBotRowView({
  avatar,
  title,
  unread,
  preview,
  accessibilityContext,
  previewBold,
  asking = false,
  previewLeading = null,
  age,
  active = false,
  dimmed = false,
  divider = false,
  disabled = false,
  onPress,
  onLongPress,
  titleTrailing = null,
  titleMark = null
}: {
  avatar: React.ReactNode
  title: string
  unread: boolean
  preview: string
  /** Extra non-preview text (e.g. server pill and offline status) included in the accessible name. */
  accessibilityContext?: string
  /** Search's matched words in the preview, drawn bold. */
  previewBold?: readonly BotSearchRange[]
  /** The line says what waits on the owner, in the asking colour. */
  asking?: boolean
  /** Drawn before the preview, e.g. a server bot's computer. */
  previewLeading?: React.ReactNode
  age: string | null
  active?: boolean
  dimmed?: boolean
  /** A hairline above it, from its text's edge (16 + 40 + 12 = 68): the Bots list's rows draw their
   *  own, since a bot's chats and lines under it have none. */
  divider?: boolean
  disabled?: boolean
  onPress: () => void
  onLongPress?: () => void
  titleTrailing?: React.ReactNode
  /** Right after the title, e.g. a shared agent's people mark. */
  titleMark?: React.ReactNode
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      delayLongPress={400}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={[
        title,
        accessibilityContext,
        preview,
        unread ? t('bots.chats.unread', 'Unread') : ''
      ]
        .filter(Boolean)
        .join(', ')}
      className={active ? 'bg-fill' : undefined}
    >
      {({ pressed }) => (
        <MotionSurface
          className="flex-row items-center gap-3 px-4 py-3"
          style={pressFillStyle(pressed, colors.fillPressed)}
        >
          {divider ? (
            <View
              className="absolute top-0 right-0 left-17 bg-separator"
              style={{ height: StyleSheet.hairlineWidth }}
            />
          ) : null}
          <View className="relative shrink-0">{avatar}</View>
          <View className="min-w-0 flex-1">
            <View className="flex-row items-center gap-1">
              <Text
                numberOfLines={1}
                weight={unread ? 'semibold' : 'medium'}
                tone={dimmed ? 'muted' : 'foreground'}
                className={titleMark ? 'shrink grow-0 basis-auto' : 'flex-1'}
              >
                {title}
              </Text>
              {titleMark ? (
                <>
                  {titleMark}
                  <View className="flex-1" />
                </>
              ) : null}
              {titleTrailing}
            </View>
            <View className="flex-row items-center gap-2">
              {previewLeading}
              <Text
                variant="subhead"
                tone={asking ? 'warning' : 'muted'}
                numberOfLines={1}
                className="flex-1"
              >
                {previewBold ? <BoldMatches text={preview} ranges={previewBold} /> : preview}
              </Text>
              {age ? (
                <Text variant="footnote" tone="muted">
                  {age}
                </Text>
              ) : null}
            </View>
          </View>
        </MotionSurface>
      )}
    </Pressable>
  )
}
