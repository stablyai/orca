import { ChevronDown, ChevronRight } from 'lucide-react-native'
import { Pressable, Text, View } from 'react-native'
import type { ActivityProject } from '../../activity/use-activity-projects'
import { MobileBotAvatar } from '../../bots/avatars/MobileBotAvatar'
import { hostBotsKey } from '../../bots/core/host-bots-read'
import { mobileBotAvatarSource } from '../../bots/host-bot-row-facts'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
import { MobileRepoIcon } from '../../components/icons/MobileRepoIcon'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { MobileForkMarkedName } from '../../session/fork/MobileForkMarkedName'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { RowPullRequest } from '../../worktree/row-presentation/RowPullRequest'
import type { AgentListSection } from '../agent-list-model'
import { rowNeedsYou, type AgentListRow } from '../agent-list-rows'
import type { AgentRowSlot } from '../agent-row-slot'
import { AgentQuestionIcon } from '../presentation/AgentStateDot'
import { ThreadRowCorner } from './ThreadRowCorner'
import { threadRowLines } from './thread-row-lines'

export type ThreadRowPlace = Readonly<{
  project: ActivityProject
  /** The section's heading is the project, so the row leaves it out. */
  headed: boolean
  /** Under Snoozed or Done: one line. */
  aside: boolean
}>

/** A Threads row, as on desktop: project and state, the thread's title, then where it runs. */
export function ThreadRowContent(props: {
  row: AgentListRow
  slot: AgentRowSlot
  place: ThreadRowPlace
  footer: AgentListSection['footer']
  computer: string | null
  /** Undefined when the row has no workers to show. */
  workersOpen?: boolean
  onToggleWorkers: () => void
  visibilityKey?: string
}) {
  const styles = useThemedStyles(stylesSheet)
  const { row, slot, workersOpen } = props
  const { aside, headed, project } = props.place
  const { bot, agent, pullRequest, executionHost } = row.entry
  const { title, own, under, host } = threadRowLines(row, props.footer, props.computer)
  const lead = bot ? (
    <MobileBotAvatar
      avatar={mobileBotAvatarSource(bot, hostBotsKey(row.hostId, executionHost?.id))}
      size={16}
    />
  ) : (
    <MobileRepoIcon repoIcon={project.icon} color={project.color} size={16} />
  )
  const corner = (
    <ThreadRowCorner row={row} slot={slot} headed={aside} visibilityKey={props.visibilityKey} />
  )
  const heavy = row.unread === true || rowNeedsYou(row) || (slot === 'woke' && !row.stale)
  const name = (lines: number) => (
    <Text
      style={[styles.title, heavy && styles.titleHeavy, row.place !== 'open' && styles.titleAside]}
      numberOfLines={lines}
    >
      {row.forked && own ? <MobileForkMarkedName name={title} /> : title}
    </Text>
  )
  if (aside && workersOpen === undefined) {
    return (
      <View style={[styles.slim, row.stale && styles.stale]}>
        {lead}
        {name(1)}
        {corner}
      </View>
    )
  }
  const names = !headed || bot !== undefined
  // With nowhere to name, the title keeps the marks rather than a line of their own.
  const footed = !names || under !== null || host !== null || workersOpen !== undefined
  const marks = (
    <View style={[styles.marks, !footed && styles.marksBesideTitle]}>
      {workersOpen === undefined ? null : (
        <WorkersToggle row={row} open={workersOpen} onToggle={props.onToggleWorkers} />
      )}
      {pullRequest ? <RowPullRequest {...pullRequest} /> : null}
      {agent.agentType && !bot ? (
        <View style={styles.toned}>
          <MobileAgentIcon agentId={agent.agentType} size={14} />
        </View>
      ) : null}
    </View>
  )
  return (
    <View style={[styles.text, row.stale && styles.stale]}>
      {names ? (
        <View style={styles.line}>
          <View style={styles.project}>
            {lead}
            <Text style={styles.meta} numberOfLines={1}>
              {bot?.name ?? project.name}
            </Text>
          </View>
          {corner}
        </View>
      ) : null}
      <View style={styles.titleLine}>
        {name(2)}
        {names ? null : corner}
        {footed ? null : marks}
      </View>
      {footed ? (
        <View style={styles.line}>
          <View style={styles.where}>
            {under ? (
              <Text style={styles.meta} numberOfLines={1}>
                {under}
              </Text>
            ) : null}
            {host ? (
              <Text style={[styles.meta, under !== null && styles.host]} numberOfLines={1}>
                {under ? ` · ${host}` : host}
              </Text>
            ) : null}
          </View>
          {marks}
        </View>
      ) : null}
    </View>
  )
}

function WorkersToggle(props: { row: AgentListRow; open: boolean; onToggle: () => void }) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const count = props.row.workers.length
  const Chevron = props.open ? ChevronDown : ChevronRight
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: props.open }}
      hitSlop={WORKERS_HIT_SLOP}
      onPress={(event) => {
        event.stopPropagation()
        props.onToggle()
      }}
      style={({ pressed }) => [styles.workers, pressed && styles.workersPressed]}
    >
      {props.row.workers.some(rowNeedsYou) ? <AgentQuestionIcon size={13} /> : null}
      <Text style={styles.meta} numberOfLines={1}>
        {count === 1
          ? t('agents.list.workers_one', '{{count}} worker', { count })
          : t('agents.list.workers_other', '{{count}} workers', { count })}
      </Text>
      <Chevron size={13} color={colors.textMuted} />
    </Pressable>
  )
}

const WORKERS_HIT_SLOP = { top: 14, bottom: 13, left: 12, right: 6 } as const

const stylesSheet = themedStyleSheet((colors) => ({
  text: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    justifyContent: 'center',
    paddingVertical: 10,
    paddingRight: spacing.lg,
    gap: 3
  },
  slim: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingRight: spacing.lg
  },
  stale: { opacity: 0.45 },
  toned: { opacity: 0.55 },
  line: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  titleLine: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm },
  project: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 6 },
  where: { flex: 1, minWidth: 0, flexDirection: 'row' },
  meta: { ...type.meta, flexShrink: 1, minWidth: 0, color: colors.textMuted },
  // A long workspace or request gives way first.
  host: { flexShrink: 0, maxWidth: '80%' },
  title: {
    ...type.rowTitle,
    flex: 1,
    minWidth: 0,
    fontWeight: '400',
    color: colors.textPrimary
  },
  titleHeavy: { fontWeight: '500' },
  titleAside: { color: colors.textSecondary },
  marks: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, flexShrink: 0 },
  marksBesideTitle: { minHeight: type.rowTitle.lineHeight },
  workers: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  workersPressed: { opacity: 0.6 }
}))
