import { Pressable, Text } from 'react-native'
import { ChevronRight } from 'lucide-react-native'
import type { Worktree, WorktreeRowView } from '../worktree/workspace-list/workspace-list-types'
import {
  mobileBotGroupLine,
  mobileBotRowLimitAndPane,
  mobileBotRowLine,
  mobileBotRowLineText,
  mobileBotRowNeedsYou,
  sideChatPaneKey,
  waitingRows
} from './mobile-bot-row-line'
import { useMobileBotUsageLimitStop } from './core/use-mobile-bot-usage-limit-stop'
import { triggerMediumImpact } from '../platform/haptics/haptics'
import { pressedStyle, spacing, type } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { AgentSpinner } from '../agents/presentation/AgentSpinner'
import { intlLocaleFor } from '../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../i18n/use-mobile-translation'
import { useTimeAgo } from '../hooks/use-time-ago'
import { useSharedNow } from '../hooks/use-now'
import { HostContextPill } from '../worktree/row-presentation/HostContextPill'
import { feedAskLine } from '../home/feed-ask-line'
import { BotFace } from './avatars/BotFace'
import { MobileBotAvatar } from './avatars/MobileBotAvatar'
import { MobileBotFaceStack } from './avatars/MobileBotFaceStack'
import { MobileConnectorSourceIcon } from './connectors/MobileConnectorSourceIcon'
import { MobileBotRowView } from './MobileBotRowView'
import { MobileBotUpNextCount } from './MobileBotRowBadges'
import type { MobileBotGroupRowFacts } from './host-bot-row-facts'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { DisclosureChevron } from '../components/list/DisclosureChevron'

function BotActivityAge({ at }: { at: number }) {
  const t = useMobileTranslation()
  return useTimeAgo(at, t)
}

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
  onPress: (previewPaneKey?: string) => void
  onLongPress?: () => void
  onToggle?: () => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const bot = view.botFacts!
  // Completed chats have no status decay. Their visible age still advances independently.
  const hasTimedStatus =
    item.agents?.some((row) => row.state !== 'done') ||
    bot.line.waits.some((wait) => wait.by !== undefined)
  const now = useSharedNow(30_000, hasTimedStatus)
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
  const stop = useMobileBotUsageLimitStop(feedHost, bot.workspaceIds, 30_000)
  const { limitText, previewPaneKey } = mobileBotRowLimitAndPane(
    stop,
    line,
    { ...bot.line, dot: bot.dot },
    now,
    t,
    intlLocale,
    { down, homeWorktreeId: item.worktreeId }
  )
  // What it asks in words, as the Bots tab says it, else the row's own line.
  // A search that found the bot by its purpose keeps showing that.
  const waiting =
    down || bot.searchPurpose || limitText !== null
      ? undefined
      : waitingRows(item.agents ?? [], bot.othersWork, now)[0]
  const askText = waiting ? feedAskLine(waiting, t) : null
  const lineText =
    limitText ??
    askText ??
    (line
      ? mobileBotRowLineText(line, now, t, intlLocale)
      : (bot.searchPurpose?.text ?? bot.statusLine))
  // The line names who waits on an access answer, since nothing else on the row says it.
  const preview = down
    ? ''
    : asking && bot.askedForAccess
      ? `${lineText} · ${t('bots.needs.access', '{{person}} asked for access', { person: bot.askedForAccess })}`
      : lineText
  // Tapping opens the chat whose words the row shows.
  const pressPaneKey = waiting ? sideChatPaneKey(waiting, bot.line.chatSessionId) : previewPaneKey
  const more = askText && needsYou > 1 ? `+${needsYou - 1}` : null
  const ageAt = !down && !limitText && !askText && line?.kind === 'activity' ? line.at : null
  const age = ageAt === null ? null : <BotActivityAge at={ageAt} />
  // The desktop's mark before a thread's label, which leads an activity line.
  const placeSource =
    !down && !limitText && !askText && line?.kind === 'activity'
      ? (line.place?.source ?? null)
      : null
  const count = view.lineageChildCount ?? 0
  // As on the desktop, every bot folds; a down host's bot is its row alone.
  const fold =
    !down && onToggle
      ? {
          label: view.lineageCollapsed
            ? t('bots.chats.unfold', 'Unfold {{name}}', { name: item.displayName })
            : t('bots.chats.fold', 'Fold {{name}}', { name: item.displayName }),
          toggle: onToggle
        }
      : null
  return (
    <MobileBotRowView
      avatar={
        <BotFace
          state={
            down || bot.paused
              ? 'asleep'
              : needsYou > 0
                ? 'ask'
                : bot.dot === 'working'
                  ? 'work'
                  : item.unread
                    ? 'new'
                    : 'idle'
          }
          size="row"
          stopped={!down && limitText !== null}
          surface={item.isActive ? colors.bgPanel : colors.bgBase}
        >
          {(size) => <MobileBotAvatar avatar={bot.avatar} size={size} circular />}
        </BotFace>
      }
      title={item.displayName}
      unread={item.unread}
      strong={item.unread || (needsYou > 0 && !down)}
      preview={preview}
      accessibilityContext={[bot.host?.label, bot.host?.word].filter(Boolean).join(', ')}
      more={more}
      previewBold={down ? undefined : bot.searchPurpose?.ranges}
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
      disabled={isReadOnly}
      onPress={() => onPress(pressPaneKey)}
      onLongPress={onLongPress}
      // The chevron sits inside the row's button, which VoiceOver reads as one element.
      accessibilityAction={
        fold ? { label: fold.label, run: fold.toggle, expanded: !view.lineageCollapsed } : undefined
      }
      titleTrailing={
        <>
          {bot.upNext ? <MobileBotUpNextCount count={bot.upNext} /> : null}
          {fold ? (
            <Pressable
              onPress={(event) => {
                event.stopPropagation()
                fold.toggle()
              }}
              accessibilityRole="button"
              accessibilityLabel={fold.label}
              accessibilityState={{ expanded: !view.lineageCollapsed }}
              aria-expanded={!view.lineageCollapsed}
              style={({ pressed }) => [styles.fold, pressed && pressedStyle]}
            >
              {view.lineageCollapsed ? (
                // The status of its most urgent live workspace, then how many it has in all.
                <>
                  {bot.foldLive ? <AgentSpinner status={bot.foldLive} /> : null}
                  {count > 0 ? <Text style={styles.count}>{count}</Text> : null}
                </>
              ) : null}
              <DisclosureChevron
                expanded={!view.lineageCollapsed}
                collapsedDeg={0}
                expandedDeg={90}
              >
                <ChevronRight size={14} color={colors.textMuted} />
              </DisclosureChevron>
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
  const colors = useMobileColors()
  const line = mobileBotGroupLine(facts.group, facts.members.length, t)
  const down = facts.host?.word !== undefined
  const age = useTimeAgo(down ? null : line.at, t)
  return (
    <MobileBotRowView
      avatar={
        <BotFace
          state={
            down
              ? 'asleep'
              : facts.dot === 'permission'
                ? 'ask'
                : facts.dot === 'working'
                  ? 'work'
                  : item.unread
                    ? 'new'
                    : 'idle'
          }
          size="row"
          surface={colors.bgBase}
        >
          {(size) => (
            <MobileBotFaceStack faces={facts.members} slot={size} ringColor={colors.bgBase} />
          )}
        </BotFace>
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
      age={age}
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

const stylesSheet = themedStyleSheet((colors) => ({
  fold: {
    minWidth: 44,
    minHeight: 44,
    marginVertical: -12,
    flexDirection: 'row',
    gap: spacing.xs,
    alignItems: 'center',
    justifyContent: 'flex-end'
  },
  count: { ...type.meta, color: colors.textMuted }
}))
