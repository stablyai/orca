import type React from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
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
import { MotionView } from '../components/motion/css-transition'
import { pressFeedbackStyle } from '../components/controls/press-feedback'
import { useReduceMotion } from '../platform/accessibility/use-reduced-motion'
import { triggerMediumImpact } from '../platform/haptics/haptics'
import { spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { AgentSpinner } from '../agents/presentation/AgentSpinner'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { useSharedNow } from '../hooks/use-now'
import { HostContextPill } from '../worktree/row-presentation/HostContextPill'
import { MobileBotFaceStack } from './MobileBotFaceStack'
import { MobileBotRowFold } from './MobileBotRowFold'
import { MobileConnectorSourceIcon } from './MobileConnectorSourceIcon'
import {
  MobileBotNeedsYouCount,
  MobileBotRowAvatar,
  MobileBotRowStatus,
  MobileBotUpNextCount
} from './MobileBotRowBadges'
import type { MobileBotGroupRowFacts } from './host-bot-row-facts'
import { useMobileColors } from '../theme/use-mobile-color-scheme'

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
  return (
    <MobileBotRowView
      avatar={
        <MobileBotRowAvatar
          avatar={bot.avatar}
          dot={down ? null : bot.dot}
          stopped={!down && limitText !== null}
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
      nested={view.botGroupMember === true}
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
          {!down &&
          !view.botGroupMember &&
          (view.lineageCollapsed || (!bot.listsChats && count > 0)) &&
          onToggle ? (
            <MobileBotRowFold
              open={!view.lineageCollapsed}
              label={
                view.lineageCollapsed
                  ? t('bots.workspaces.show', 'Show {{name}}’s workspaces', {
                      name: item.displayName
                    })
                  : t('bots.workspaces.hide', 'Hide {{name}}’s workspaces', {
                      name: item.displayName
                    })
              }
              count={count}
              // The status of its most urgent live workspace, then how many it has in all.
              leading={bot.foldLive ? <AgentSpinner status={bot.foldLive} /> : null}
              onToggle={onToggle}
            />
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
  fold,
  onPress,
  onLongPress,
  onToggle
}: {
  item: Worktree
  facts: MobileBotGroupRowFacts
  isReadOnly: boolean
  divider?: boolean
  /** Set when its members list under it: whether it is the open group, and how many. */
  fold?: { open: boolean; count: number }
  onPress: () => void
  onLongPress?: () => void
  onToggle?: () => void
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
          <MobileBotFaceStack faces={facts.members} />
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
      action={
        fold && onToggle ? (
          <MobileBotRowFold
            open={fold.open}
            label={
              fold.open
                ? t('bots.groups.hideContents', 'Hide {{name}}’s contents', {
                    name: item.displayName
                  })
                : t('bots.groups.showContents', 'Show {{name}}’s contents', {
                    name: item.displayName
                  })
            }
            count={fold.count}
            onToggle={onToggle}
          />
        ) : null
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
  nested = false,
  disabled = false,
  onPress,
  onLongPress,
  titleTrailing = null,
  titleMark = null,
  action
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
  /** A hairline above it, from its text's edge: the Bots list's rows draw their own, since a
   *  bot's chats and lines under it have none. */
  divider?: boolean
  /** A member under its open group, one step in. */
  nested?: boolean
  disabled?: boolean
  onPress: () => void
  onLongPress?: () => void
  titleTrailing?: React.ReactNode
  /** Right after the title, e.g. a shared agent's people mark. */
  titleMark?: React.ReactNode
  action?: React.ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const reduceMotion = useReduceMotion()
  const t = useMobileTranslation()
  const button = (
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
      style={[action ? styles.main : null, active ? styles.active : null]}
    >
      {({ pressed }) => (
        <MotionView
          style={[
            styles.row,
            nested && styles.nested,
            action ? styles.withAction : null,
            pressFeedbackStyle('row', pressed, { fill: colors.translucentFill, reduceMotion })
          ]}
        >
          {divider ? <View style={styles.divider} /> : null}
          <View style={styles.avatar}>{avatar}</View>
          <View style={styles.main}>
            <View style={styles.titleRow}>
              <Text
                numberOfLines={1}
                style={[
                  styles.title,
                  titleMark ? styles.titleMarked : null,
                  unread && styles.unread,
                  dimmed && styles.titleDimmed
                ]}
              >
                {title}
              </Text>
              {titleMark ? (
                <>
                  {titleMark}
                  <View style={styles.fill} />
                </>
              ) : null}
              {titleTrailing}
            </View>
            <View style={styles.activity}>
              {previewLeading}
              <Text
                numberOfLines={1}
                style={[
                  styles.preview,
                  dimmed && styles.previewDimmed,
                  asking && styles.previewAsking
                ]}
              >
                {previewBold ? <BoldMatches text={preview} ranges={previewBold} /> : preview}
              </Text>
              {age ? <Text style={styles.age}>{age}</Text> : null}
            </View>
          </View>
        </MotionView>
      )}
    </Pressable>
  )
  return action ? (
    <View style={[styles.rowActions, active ? styles.active : null]}>
      {button}
      {action}
    </View>
  ) : (
    button
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    minHeight: 64
  },
  nested: { paddingLeft: spacing.lg + spacing.md },
  withAction: { paddingRight: spacing.xs },
  rowActions: { flexDirection: 'row', alignItems: 'center', paddingRight: spacing.lg },
  avatar: { position: 'relative', flexShrink: 0 },
  divider: {
    position: 'absolute',
    top: 0,
    right: 0,
    // The title's edge: the row's padding, the 32 pt picture and its gap.
    left: spacing.lg + 32 + spacing.md,
    height: StyleSheet.hairlineWidth,
    backgroundColor: colors.separator
  },
  main: { flex: 1, minWidth: 0 },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  title: { ...type.rowTitle, flex: 1, fontWeight: '500', color: colors.textPrimary },
  titleMarked: { flexGrow: 0, flexShrink: 1, flexBasis: 'auto' },
  fill: { flex: 1 },
  unread: { fontWeight: '600' },
  // Paused or offline: greyer text at full opacity, the line naming the state.
  titleDimmed: { color: colors.textSecondary },
  activity: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginTop: spacing.xxs },
  preview: { ...type.rowSubtitle, flex: 1, color: colors.textSecondary },
  previewDimmed: { color: colors.textMuted },
  previewAsking: { color: colors.agentQuestion },
  age: { ...type.meta, color: colors.textMuted },
  active: { backgroundColor: colors.bgPanel }
}))
