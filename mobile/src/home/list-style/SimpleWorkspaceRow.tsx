import { ChevronDown, ChevronRight } from 'lucide-react-native'
import { memo } from 'react'
import { Pressable, Text, View } from 'react-native'
import type { WorktreeStatus } from '../../../../src/shared/worktree/row-display/worktree-status-rollup'
import { AgentSpinner } from '../../agents/presentation/AgentSpinner'
import { FailedLabel } from '../../components/feedback/FailedLabel'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
import { LIST_LEADING_SLOT } from '../../components/list/ListRow'
import { useSharedNow } from '../../hooks/use-now'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { PrStateIcon } from '../../source-control/review/status/PrStateIcon'
import { spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { agentDotState, formatTimeAgo } from '../../worktree/agent-lineage/agent-row-display'
import { areStructurallyEqual } from '../../worktree/catalog/structural-equality'
import { prStateColor } from '../../worktree/row-presentation/WorktreeMetaGlyphs'
import { isWorktreeActive } from '../../worktree/workspace-list/workspace-row-filtering'
import { workspaceActivityAt } from './simple-workspace-fold'
import type {
  WorkspaceListItem,
  Worktree,
  WorktreeRowView
} from '../../worktree/workspace-list/workspace-list-types'

const LIVE_AGENT_STATES = new Set(['working', 'monitoring', 'blocked', 'waiting', 'permission'])
const MAX_FACES = 3
// One lineage step puts a child's state under its parent's name; deeper steps stop growing.
const LINEAGE_STEP = LIST_LEADING_SLOT + spacing.md
const MAX_LINEAGE_STEPS = 2

/** One workspace on one line: its state, its name and PR, one thing on the right, then where and when. */
export const SimpleWorkspaceRow = memo(function SimpleWorkspaceRow(props: {
  item: Worktree
  view: WorktreeRowView
  /** Null until a live read says (rows from the phone's store carry no agent state). */
  status: WorktreeStatus | null
  /** The computer, named only when the list spans more than one. */
  computer: string | null
  /** Children that need the user, for the parent's children line. */
  childrenNeedingYou: number
  onPress: (item: Worktree) => void
  onToggleLineage?: (item: WorkspaceListItem) => void
}) {
  const { item, view, status } = props
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const now = useSharedNow(30_000)
  const sleeping = status !== null && !isWorktreeActive(item)
  const name = item.displayName || item.repo
  const prState = item.linkedPR?.state ?? ''
  const liveAgents = (item.agents ?? []).flatMap((agent) =>
    agent.agentType && LIVE_AGENT_STATES.has(agentDotState(agent, now))
      ? [{ paneKey: agent.paneKey, agentType: agent.agentType }]
      : []
  )
  const failed = status === 'failed'
  const at = workspaceActivityAt(item)
  const when = at === null ? null : formatTimeAgo(at, now, t)
  // A row on another host names it, unless that is the computer already named.
  const host = view.hostContextLabel === props.computer ? null : view.hostContextLabel
  const where = [props.computer, host, when].filter(Boolean).join(' · ')
  const depth = Math.min(Math.max(0, view.lineageDepth ?? 0), MAX_LINEAGE_STEPS)
  const childCount = view.lineageChildCount ?? 0
  const childLabel =
    childCount === 1
      ? t('homeWorkspaces.simple.children_one', '{{count}} child workspace', { count: childCount })
      : t('homeWorkspaces.simple.children_other', '{{count}} child workspaces', {
          count: childCount
        })
  const needing = props.childrenNeedingYou
  const needYou =
    needing === 0
      ? null
      : needing === 1
        ? t('agents.sections.needYouCount_one', '{{count}} needs you', { count: 1 })
        : t('agents.sections.needYouCount_other', '{{count}} need you', { count: needing })
  const spoken = [
    name,
    item.unread ? t('agents.list.unread', 'Unread') : null,
    item.linkedPR
      ? t('homeWorkspaces.simple.pullRequest', 'Pull request {{state}}', {
          state: prState.toLowerCase()
        })
      : null,
    failed ? t('agents.sections.failed', 'Failed') : null,
    where
  ]
    .filter(Boolean)
    .join(', ')
  const { onToggleLineage } = props
  return (
    <View style={styles.cell}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={spoken}
        onPress={() => props.onPress(item)}
        style={({ pressed }) => [
          styles.row,
          depth > 0 && { paddingLeft: spacing.lg + depth * LINEAGE_STEP },
          view.dimmed && styles.dimmed,
          pressed && styles.pressed
        ]}
      >
        <View style={styles.lane}>
          <AgentSpinner status={status} workingMode={item.workingMode} sleeping={sleeping} />
        </View>
        <View style={styles.text}>
          <View style={styles.titleLine}>
            <Text style={[styles.title, item.unread && styles.titleUnread]} numberOfLines={1}>
              {name}
            </Text>
            {item.linkedPR ? (
              <PrStateIcon state={prState} size={14} color={prStateColor(prState, colors)} />
            ) : null}
            <View style={styles.spacer} />
            {failed ? (
              <FailedLabel />
            ) : liveAgents.length > 0 ? (
              <View style={styles.faces}>
                {liveAgents.slice(0, MAX_FACES).map((agent, index) => (
                  <View key={agent.paneKey} style={[styles.face, index > 0 && styles.faceStacked]}>
                    <MobileAgentIcon agentId={agent.agentType} size={16} />
                  </View>
                ))}
                {liveAgents.length > MAX_FACES ? (
                  <Text style={styles.more}>+{liveAgents.length - MAX_FACES}</Text>
                ) : null}
              </View>
            ) : null}
          </View>
          {where ? (
            <Text style={styles.where} numberOfLines={1}>
              {where}
            </Text>
          ) : null}
        </View>
      </Pressable>
      {childCount > 0 && onToggleLineage ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: !view.lineageCollapsed }}
          accessibilityLabel={[childLabel, needYou].filter(Boolean).join(', ')}
          hitSlop={CHILDREN_HIT_SLOP}
          onPress={() => onToggleLineage({ row: item, view })}
          style={({ pressed }) => [
            styles.children,
            { paddingLeft: spacing.lg + depth * LINEAGE_STEP + LINEAGE_STEP },
            pressed && styles.childrenPressed
          ]}
        >
          <Text style={styles.childrenText} numberOfLines={1}>
            {childLabel}
            {needYou ? (
              <>
                {' · '}
                <Text style={styles.childrenNeedYou}>{needYou}</Text>
              </>
            ) : null}
          </Text>
          {view.lineageCollapsed ? (
            <ChevronRight size={13} color={colors.textMuted} />
          ) : (
            <ChevronDown size={13} color={colors.textMuted} />
          )}
        </Pressable>
      ) : null}
    </View>
  )
}, areStructurallyEqual)

const CHILDREN_HIT_SLOP = { top: 6, bottom: 6 } as const

const stylesSheet = themedStyleSheet((colors) => ({
  // Opaque on the page, so the list scrolls cleanly under the bottom bar's fade.
  cell: { backgroundColor: colors.groupedPage },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    paddingLeft: spacing.lg,
    paddingRight: spacing.lg
  },
  pressed: { backgroundColor: colors.translucentFill },
  dimmed: { opacity: 0.6 },
  lane: {
    width: LIST_LEADING_SLOT,
    height: type.rowTitle.lineHeight,
    marginTop: 11,
    alignItems: 'center',
    justifyContent: 'center'
  },
  text: { flex: 1, minWidth: 0, paddingTop: 11, paddingBottom: 11, gap: 1 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 21 },
  title: {
    ...type.rowTitle,
    flexShrink: 1,
    minWidth: 0,
    fontWeight: '500',
    color: colors.textPrimary
  },
  titleUnread: { fontWeight: '600' },
  spacer: { flex: 1, minWidth: spacing.sm },
  faces: { flexDirection: 'row', alignItems: 'center', flexShrink: 0 },
  face: {
    width: 18,
    height: 18,
    borderRadius: 5,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.groupedPage
  },
  faceStacked: { marginLeft: -4 },
  more: { ...type.meta, marginLeft: 4, color: colors.textMuted },
  where: { ...type.rowSubtitle, color: colors.textMuted },
  children: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: -6,
    paddingBottom: 10,
    paddingRight: spacing.lg
  },
  childrenPressed: { opacity: 0.6 },
  childrenText: { ...type.rowSubtitle, flexShrink: 1, color: colors.textMuted },
  childrenNeedYou: { color: colors.agentQuestionText }
}))
