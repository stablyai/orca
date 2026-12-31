import { memo } from 'react'
import { Text, View } from 'react-native'
import { accessRequestPerson } from '../../../src/shared/bots/access/bot-access-request'
import { CONNECTOR_SOURCE_NAMES } from '../../../src/shared/connectors/external-conversation-link'
import {
  agentRowSwipeActions,
  clearSwipeAction,
  type AgentListRowHandlers
} from '../agents/agent-row-swipe-actions'
import { agentStatusGroup, rowNeedsYou } from '../agents/agent-list-rows'
import { agentListPreview } from '../agents/agent-list-row-text'
import { AgentAgedPressable, AgentRelativeTime } from '../agents/presentation/AgentRelativeTime'
import { MobileBotAvatar } from '../bots/avatars/MobileBotAvatar'
import { mobileBotAvatarSource } from '../bots/host-bot-row-facts'
import { hostBotsKey } from '../bots/core/host-bots-read'
import { itemQuestionLine } from '../bots/items/MobileBotItemRow'
import { feedAskLine } from '../home/feed-ask-line'
import { PressWash } from '../components/list/PressWash'
import { SwipeRowActions } from '../components/list/SwipeRowActions'
import type { HostProfile } from '../host-catalog/host-profile'
import { useHostDisplay } from '../host-descriptors/use-host-display'
import type { Translate } from '../i18n/mobile-i18n'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { triggerMediumImpact } from '../platform/haptics/haptics'
import { MobileForkMarkedName } from '../session/fork/MobileForkMarkedName'
import { mobileForkAccessibleName } from '../session/fork/mobile-fork-marked-name'
import { radii, spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { agentStateLabel } from '../worktree/agent-lineage/agent-row-display'
import { areStructurallyEqual } from '../worktree/catalog/structural-equality'
import { activityEntryNeedsYou, activityEntryUnread, type ActivityEntry } from './activity-entries'
import { MobileProjectTile } from './MobileProjectTile'
import type { ActivityProject } from './use-activity-projects'

type BotEntry = Extract<ActivityEntry, { kind: 'item' | 'access' }>
type ItemEntry = Extract<ActivityEntry, { kind: 'item' }>

const AVATAR_SIZE = 36
/** Where a row's text starts; separators line up with it. */
export const ACTIVITY_ROW_TEXT_INSET = spacing.lg + AVATAR_SIZE + spacing.md

type RowText = { title: string; preview: string; source: string; failed: boolean }

function rowText(entry: ActivityEntry, project: ActivityProject | null, t: Translate): RowText {
  if (entry.kind === 'item') {
    return {
      title: entry.item.title,
      preview: itemQuestionLine(entry.item, t) ?? '',
      source: entry.bot.title,
      failed: false
    }
  }
  if (entry.kind === 'access') {
    const { request, bot } = entry
    return {
      title: t('activity.access.title', '{{person}} wants to ask {{bot}}', {
        person: accessRequestPerson(request),
        bot: bot.title
      }),
      preview: [CONNECTOR_SOURCE_NAMES[request.source], request.workspaceName]
        .filter(Boolean)
        .join(' · '),
      source: bot.title,
      failed: false
    }
  }
  const { row } = entry
  const group = agentStatusGroup(row.dotState)
  const failed = group === 'failed'
  return {
    title: row.title,
    // The dot's colour alone must not be what says a turn failed.
    preview: [
      failed ? agentStateLabel(row.dotState, t) : '',
      // An ask reads the same here as on Feed.
      rowNeedsYou(row)
        ? feedAskLine(row.entry.agent, t)
        : agentListPreview(row.entry.agent, group, row.title)
    ]
      .filter(Boolean)
      .join(' · '),
    source: [row.entry.bot?.name ?? project?.name, row.entry.executionHost?.label]
      // A bot's chat is often titled with its name.
      .filter((part) => part && part !== row.title)
      .join(' · '),
    failed
  }
}

/** One thing that waits on the user or finished: what it is, what it says, and the bot or project it's from. */
export const MobileActivityRow = memo(function MobileActivityRow(props: {
  entry: ActivityEntry
  /** An agent row's project; null when a bot is the source. */
  project: ActivityProject | null
  host: HostProfile | null
  nameDesktop: boolean
  handlers: AgentListRowHandlers
  onOpenBot: (entry: BotEntry) => void
  onClearItem: (entry: ItemEntry) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const { entry, project, handlers } = props
  const hostTitle = useHostDisplay(props.host).title
  const desktop = entry.kind === 'agent' ? hostTitle : entry.bot.hostLabel
  const agentRow = entry.kind === 'agent' ? entry.row : null
  const { title, preview, source, failed } = rowText(entry, project, t)
  const place = [source, props.nameDesktop ? desktop : null].filter(Boolean).join(' · ')
  const needsYou = activityEntryNeedsYou(entry)
  const unread = activityEntryUnread(entry)
  const swipe = agentRow
    ? agentRowSwipeActions(agentRow, handlers, colors, t)
    : entry.kind === 'item'
      ? { trailing: clearSwipeAction(() => props.onClearItem(entry), colors, t) }
      : {}
  const leading = needsYou ? undefined : swipe.leading
  const longPress = agentRow
    ? () => {
        triggerMediumImpact()
        handlers.onLongPress(agentRow)
      }
    : undefined
  const open = () => (entry.kind === 'agent' ? handlers.onOpen(entry.row) : props.onOpenBot(entry))
  return (
    // An ask stays bold until it is answered, so marking it read would do nothing.
    <SwipeRowActions
      key={entry.kind === 'item' ? entry.item.othersLastEventId : entry.at}
      leading={leading}
      trailing={swipe.trailing}
      trailingCommits
      inMenu={longPress !== undefined}
    >
      {(guardPress) => (
        <AgentAgedPressable
          accessibilityRole="button"
          at={entry.at}
          spokenLabel={(age) =>
            [
              agentRow?.forked ? mobileForkAccessibleName(title, t) : title,
              needsYou
                ? t('agents.sections.needsYou', 'Needs you')
                : unread
                  ? t('agents.list.unread', 'Unread')
                  : null,
              preview,
              place,
              age
            ]
              .filter(Boolean)
              .join(', ')
          }
          accessibilityActions={[
            ...(longPress
              ? [
                  {
                    name: 'longpress',
                    label: t('agents.list.actions', 'Actions for {{title}}', { title })
                  }
                ]
              : []),
            ...(leading ? [{ name: 'read', label: leading.accessibilityLabel }] : []),
            ...(swipe.trailing ? [{ name: 'clear', label: swipe.trailing.accessibilityLabel }] : [])
          ]}
          onAccessibilityAction={(event) => {
            if (event.nativeEvent.actionName === 'longpress') {
              longPress?.()
            } else if (event.nativeEvent.actionName === 'read') {
              leading?.onPress()
            } else if (event.nativeEvent.actionName === 'clear') {
              swipe.trailing?.onPress()
            }
          }}
          style={styles.row}
          onPress={guardPress(open)}
          onLongPress={longPress}
          delayLongPress={400}
        >
          {({ pressed }) => (
            <>
              {pressed ? <PressWash /> : null}
              <View style={[styles.avatar, !unread && styles.avatarRead]}>
                <ActivityAvatar entry={entry} project={project} />
              </View>
              <View style={styles.text}>
                <View style={styles.titleLine}>
                  <Text style={[styles.title, unread && styles.titleUnread]} numberOfLines={1}>
                    {agentRow?.forked ? <MobileForkMarkedName name={title} /> : title}
                  </Text>
                  {needsYou || failed ? (
                    <View style={[styles.dot, needsYou ? styles.dotNeedsYou : styles.dotFailed]} />
                  ) : null}
                  {entry.at > 0 ? (
                    <AgentRelativeTime
                      at={entry.at}
                      style={[styles.time, unread && styles.timeUnread]}
                    />
                  ) : null}
                </View>
                {preview ? (
                  <Text style={[styles.preview, unread && styles.previewUnread]} numberOfLines={1}>
                    {preview}
                  </Text>
                ) : null}
                <Text style={styles.place} numberOfLines={1}>
                  {place}
                </Text>
              </View>
            </>
          )}
        </AgentAgedPressable>
      )}
    </SwipeRowActions>
  )
}, areStructurallyEqual)

function ActivityAvatar(props: { entry: ActivityEntry; project: ActivityProject | null }) {
  const { entry, project } = props
  if (entry.kind !== 'agent') {
    const { bot } = entry
    return (
      <MobileBotAvatar
        avatar={mobileBotAvatarSource(bot.bot, bot.computerKey)}
        size={AVATAR_SIZE}
      />
    )
  }
  const { row } = entry
  if (row.entry.bot) {
    return (
      <MobileBotAvatar
        avatar={mobileBotAvatarSource(
          row.entry.bot,
          hostBotsKey(row.hostId, row.entry.executionHost?.id)
        )}
        size={AVATAR_SIZE}
      />
    )
  }
  return project ? <MobileProjectTile project={project} size={AVATAR_SIZE} /> : null
}

const stylesSheet = themedStyleSheet((colors) => ({
  // Opaque so swipe actions stay hidden behind the row; the press wash layers over it.
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: 10,
    backgroundColor: colors.groupedPage
  },
  avatar: { marginTop: 2 },
  avatarRead: { opacity: 0.6 },
  text: { flex: 1, minWidth: 0, gap: 1 },
  titleLine: { flexDirection: 'row', alignItems: 'center' },
  title: { ...type.rowTitle, flex: 1, minWidth: 0, fontWeight: '400', color: colors.textSecondary },
  titleUnread: { fontWeight: '600', color: colors.textPrimary },
  dot: { width: 8, height: 8, borderRadius: radii.pill, marginLeft: spacing.sm },
  dotNeedsYou: { backgroundColor: colors.agentQuestion },
  dotFailed: { backgroundColor: colors.statusRed },
  // Wide enough for "40m", so the dots line up down the list.
  time: {
    ...type.meta,
    minWidth: 30,
    marginLeft: spacing.xs,
    flexShrink: 0,
    textAlign: 'right',
    color: colors.textMuted
  },
  timeUnread: { fontWeight: '600', color: colors.textSecondary },
  preview: { ...type.rowSubtitle, color: colors.textMuted },
  previewUnread: { color: colors.answerCardTextSecondary },
  place: { ...type.meta, color: colors.textMuted }
}))
