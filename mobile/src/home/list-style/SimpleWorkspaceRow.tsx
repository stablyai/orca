import { ChevronDown, ChevronRight, Eye, EyeOff, Pin, PinOff, Trash2 } from 'lucide-react-native'
import { memo, useEffect, useRef } from 'react'
import { Pressable, Text, View, type AccessibilityActionEvent } from 'react-native'
import type { WorktreeStatus } from '../../../../src/shared/worktree/row-display/worktree-status-rollup'
import { AgentAgedPressable, AgentRelativeTime } from '../../agents/presentation/AgentRelativeTime'
import { AgentSpinner } from '../../agents/presentation/AgentSpinner'
import { FailedLabel } from '../../components/feedback/FailedLabel'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
import { LIST_LEADING_SLOT } from '../../components/list/ListRow'
import { SwipeRowActions, type SwipeRowAction } from '../../components/list/SwipeRowActions'
import { LitRow } from '../../components/list/LitRow'
import { ArrivalFade } from '../../components/motion/ArrivalFade'
import { isFolderWorkspaceRemoval } from '../../host-screen/workspace-actions/workspace-delete-loss'
import type { Translate } from '../../i18n/mobile-i18n'
import { useIsBeside, useNothingBeside } from '../../navigation/open-beside'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { triggerMediumImpact } from '../../platform/haptics/haptics'
import { spokenPullRequest } from '../../source-control/review/pull-request/checks/pr-checks-presentation'
import { spacing, type, type MobilePalette } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useTitleLine } from '../../theme/use-title-line'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { agentListTitle } from '../../agents/agent-list-row-text'
import { mobileAgentHostKey, useMobileAgentHostScope } from '../../agents/mobile-agent-host-context'
import { formatMobileAgentTypeLabel } from '../../agents/mobile-tui-agents'
import { useMobileRegisteredAgentLabelsVersion } from '../../agents/use-mobile-tui-agent-label'
import { emptyChatAgents } from '../../worktree/row-presentation/worktree-host-row-identity'
import { areStructurallyEqual } from '../../worktree/catalog/structural-equality'
import { WorktreeUnsavedName } from '../../worktree/row-presentation/WorktreeUnsavedName'
import { RowPullRequest } from '../../worktree/row-presentation/RowPullRequest'
import { isWorktreeActive } from '../../worktree/workspace-list/workspace-row-filtering'
import type {
  WorkspaceListItem,
  Worktree,
  WorktreeRowView
} from '../../worktree/workspace-list/workspace-list-types'
import { workspaceActivityAt } from '../../worktree/workspace-list/workspace-activity'
import { LINEAGE_STEP, LineageRail } from './LineageRail'

const MAX_FACES = 3
// Deeper lineage steps stop growing.
const MAX_LINEAGE_STEPS = 2

type SimpleRowSwipe = {
  onToggleRead: (item: Worktree) => void
  onTogglePin: (item: Worktree) => void
  pinned: boolean
}

/** Home's swipe. Git can't remove a primary checkout, as in the row's menu. */
function deleteSwipe(
  item: Worktree,
  onPress: () => void,
  colors: MobilePalette,
  t: Translate
): SwipeRowAction | null {
  if (item.isMainWorktree === true) {
    return null
  }
  const isFolder = isFolderWorkspaceRemoval(item)
  return {
    label: isFolder ? t('common.remove', 'Remove') : t('common.delete', 'Delete'),
    accessibilityLabel: isFolder
      ? t('hostScreen.deleteConfirm.removeTitle', 'Remove workspace')
      : t('common.delete', 'Delete'),
    icon: Trash2,
    background: colors.statusRed,
    foreground: colors.onStatusRed,
    onPress
  }
}

/** A Home row's hold and swipe, for a screen reader. */
function homeRowActions(
  name: string,
  openMenu: (() => void) | undefined,
  swipe: SwipeRowAction | null,
  t: Translate
) {
  const menu = t('agents.list.actions', 'Actions for {{title}}', { title: name })
  return {
    accessibilityActions: [
      { name: 'longpress', label: menu },
      ...(swipe ? [{ name: 'delete', label: swipe.accessibilityLabel }] : [])
    ],
    onAccessibilityAction: ({ nativeEvent }: AccessibilityActionEvent) =>
      nativeEvent.actionName === 'delete' ? swipe?.onPress() : openMenu?.()
  }
}

/** One workspace: its state, its name and PR, one thing on the right, then where and when. */
export const SimpleWorkspaceRow = memo(function SimpleWorkspaceRow(props: {
  item: Worktree
  view: WorktreeRowView
  /** Null until a live read says (rows from the phone's store carry no agent state). */
  status: WorktreeStatus | null
  /** The computer, named only when the list spans more than one. */
  computer: string | null
  /** Its project heading already names the project. */
  hideProject?: boolean
  /** Children that need the user, for the parent's children line. */
  childrenNeedingYou: number
  /** The last row under its parent: its lineage line fades out. */
  lastChild?: boolean
  isReadOnly?: boolean
  /** The list fades every row, as an offline computer's page does. */
  listFaded?: boolean
  unsavedName?: string
  /** The paired computer the row came from, handed back with each act: a kept row object can't be looked up. */
  computerId?: string
  /** The finger has stayed on the row, a moment before its tap ends. */
  onPressIn?: (item: Worktree) => void
  onPress: (item: Worktree, computerId?: string) => void
  onLongPress?: (item: Worktree, computerId?: string) => void
  /** Home's swipe; it only asks. A computer's page swipes to `swipe` instead. */
  onDelete?: (item: Worktree, computerId?: string) => void
  onToggleLineage?: (item: WorkspaceListItem) => void
  swipe?: SimpleRowSwipe
  /** A computer's page sits on the base surface; Home's lists on the grouped page. */
  onBase?: boolean
  /** A computer's page names the latest chat before where and when; Home keeps the line to those. */
  showChat?: boolean
}) {
  const { item, view, swipe } = props
  const status = settledStatus(props.status, item)
  const beside = useIsBeside(props.computerId, item.worktreeId)
  const active = useNothingBeside() && item.isActive === true
  // What reaches a row already on screen, as a live read's agents do a stored one, fades into its place.
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
  }, [])
  const reduceMotion = useReduceMotion()
  const fadesIn = mounted.current && reduceMotion === false
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const titleLine = useTitleLine()
  const sleeping = status !== null && !isWorktreeActive(item)
  // An away or offline row already fades whole; dimming its text too would double it.
  const dimSleeping = sleeping && !view.dimmed && !props.listFaded
  const sleepingMuted = dimSleeping ? styles.sleepingMuted : null
  const sleepingMutedColor = dimSleeping ? colors.textSleepingMuted : undefined
  const chevronColor = sleepingMutedColor ?? colors.textMuted
  const name = item.displayName || item.repo
  const prState = item.linkedPR?.state ?? ''
  // Newest first: the right side shows each kind of agent once, the second line names the latest chat.
  const agents = [...(item.agents ?? [])].sort((a, b) => b.updatedAt - a.updatedAt)
  const agentKinds = [
    ...new Set([
      ...agents.flatMap((agent) => (agent.agentType ? [agent.agentType] : [])),
      ...(emptyChatAgents(item) ?? [])
    ])
  ]
  const contextHost = useMobileAgentHostScope()
  const agentHost = mobileAgentHostKey(
    props.computerId ?? contextHost,
    view.hostContextHostId ?? item.hostId
  )
  useMobileRegisteredAgentLabelsVersion(agentHost)
  const latest = agents[0]
  const latestTitle = latest ? agentListTitle(latest, agentHost) : null
  const session =
    props.showChat &&
    latestTitle &&
    latestTitle !== name &&
    latestTitle !== formatMobileAgentTypeLabel(latest?.agentType ?? null, agentHost)
      ? latestTitle
      : null
  const failed = status === 'failed'
  const at = workspaceActivityAt(item)
  // A row on another host names it, unless that is the computer already named.
  const host = view.hostContextLabel === props.computer ? null : view.hostContextLabel
  const project = props.hideProject ? null : item.repo
  const where = [project, props.computer, host].filter(Boolean).join(' · ')
  const health = view.hostContextHealthLabel
  const place = (
    <>
      {session ? (
        <ArrivalFade animate={fadesIn} style={styles.session}>
          <Text style={[styles.where, sleepingMuted]} numberOfLines={1}>
            {session}
          </Text>
        </ArrivalFade>
      ) : null}
      {where ? (
        <Text style={[styles.where, styles.whereRest, sleepingMuted]} numberOfLines={1}>
          {session ? ` · ${where}` : where}
        </Text>
      ) : null}
    </>
  )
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
  const spokenBase = [
    name,
    item.unread ? t('agents.list.unread', 'Unread') : null,
    item.linkedPR ? spokenPullRequest(item.linkedPR, t) : null,
    failed ? t('agents.sections.failed', 'Failed') : null,
    where,
    health
  ]
    .filter(Boolean)
    .join(', ')
  const { onToggleLineage, onLongPress, onDelete, computerId } = props
  const longPress = onLongPress
    ? () => {
        triggerMediumImpact()
        onLongPress(item, computerId)
      }
    : undefined
  const deleteAction = onDelete
    ? deleteSwipe(item, () => onDelete(item, computerId), colors, t)
    : null
  return (
    <SwipeRowActions
      inMenu
      enabled={!props.isReadOnly && (swipe !== undefined || deleteAction !== null)}
      // Both on the trailing side: a swipe right from the left edge is the system's Back.
      trailing={
        swipe
          ? [
              {
                label: item.unread
                  ? t('agents.swipe.read', 'Read')
                  : t('agents.swipe.unread', 'Unread'),
                accessibilityLabel: item.unread
                  ? t('hostScreen.hostScreenOverlays.markRead', 'Mark as read')
                  : t('hostScreen.hostScreenOverlays.markUnread', 'Mark as unread'),
                icon: item.unread ? Eye : EyeOff,
                background: colors.accentBlue,
                foreground: colors.onAccent,
                onPress: () => swipe.onToggleRead(item)
              },
              {
                label: swipe.pinned
                  ? t('hostScreen.hostScreenOverlays.unpin', 'Unpin')
                  : t('hostScreen.hostScreenOverlays.pin', 'Pin'),
                accessibilityLabel: swipe.pinned
                  ? t('hostScreen.hostScreenOverlays.unpin', 'Unpin')
                  : t('hostScreen.hostScreenOverlays.pin', 'Pin'),
                icon: swipe.pinned ? PinOff : Pin,
                background: colors.textMuted,
                foreground: colors.onAccent,
                onPress: () => swipe.onTogglePin(item)
              }
            ]
          : (deleteAction ?? undefined)
      }
    >
      {(guardPress, guardDragRelease) => (
        <View style={[styles.cell, props.onBase && styles.cellOnBase, active && styles.cellActive]}>
          {beside ? <LitRow /> : null}
          {depth > 0 ? <LineageRail depth={depth} fades={props.lastChild === true} /> : null}
          {childCount > 0 && onToggleLineage && !view.lineageCollapsed ? (
            // Open children hang off a line that starts just under this row's state.
            <LineageRail depth={depth + 1} fades={false} top={RAIL_PARENT_TOP} />
          ) : null}
          <AgentAgedPressable
            accessibilityRole="button"
            aria-current={beside || undefined}
            at={at ?? 0}
            spokenLabel={(when) =>
              when ? (spokenBase ? `${spokenBase}, ${when}` : when) : spokenBase
            }
            disabled={props.isReadOnly}
            onPressIn={() => props.onPressIn?.(item)}
            onPress={guardPress(() => props.onPress(item, computerId))}
            onLongPress={longPress}
            {...(onDelete && homeRowActions(name, longPress, deleteAction, t))}
            delayLongPress={400}
            style={({ pressed }) => [
              styles.row,
              depth > 0 && { paddingLeft: spacing.lg + depth * LINEAGE_STEP },
              view.dimmed && styles.dimmed,
              pressed && styles.pressed
            ]}
          >
            <View style={[styles.lane, titleLine]}>
              <AgentSpinner
                status={status}
                workingMode={item.workingMode}
                sleeping={sleeping}
                largeQuestion
              />
            </View>
            <View style={styles.text}>
              <View style={styles.titleLine}>
                <Text
                  // Unread and needs-you rows stand a little heavier than settled ones.
                  style={[
                    styles.title,
                    dimSleeping && styles.titleSleeping,
                    (item.unread || status === 'permission') && styles.titleUnread
                  ]}
                  numberOfLines={1}
                >
                  {name}
                </Text>
                {item.linkedPR ? (
                  <RowPullRequest
                    number={item.linkedPR.number}
                    state={prState}
                    numberColor={sleepingMutedColor}
                  />
                ) : null}
                <View style={styles.spacer} />
                {failed ? (
                  <FailedLabel />
                ) : agentKinds.length > 0 ? (
                  <ArrivalFade animate={fadesIn} style={styles.faces}>
                    {agentKinds.slice(0, MAX_FACES).map((agentType, index) => (
                      <View
                        key={agentType}
                        style={[
                          styles.face,
                          props.onBase && styles.cellOnBase,
                          active && styles.cellActive,
                          beside && styles.faceLit,
                          index > 0 && styles.faceStacked
                        ]}
                      >
                        <View style={styles.toned}>
                          <MobileAgentIcon agentId={agentType} hostId={agentHost} size={14} />
                        </View>
                      </View>
                    ))}
                    {agentKinds.length > MAX_FACES ? (
                      <Text style={[styles.more, sleepingMuted]}>
                        +{agentKinds.length - MAX_FACES}
                      </Text>
                    ) : null}
                  </ArrivalFade>
                ) : null}
              </View>
              {session || where || health || at !== null || item.keptLine ? (
                <View style={styles.whereLine}>
                  {health ? (
                    <View style={styles.trouble}>
                      {place}
                      <Text
                        style={[
                          styles.where,
                          styles.health,
                          session || where ? styles.healthAfterName : undefined
                        ]}
                        numberOfLines={1}
                      >
                        {/* On the web a one-line text drops a plain leading space. */}
                        {session || where ? `\u00a0· ${health}` : health}
                      </Text>
                    </View>
                  ) : (
                    place
                  )}
                  {/* Under the agent marks, so the right edge scans for recency. */}
                  {at !== null ? (
                    <ArrivalFade animate={fadesIn} style={styles.when}>
                      <AgentRelativeTime at={at} style={[styles.whenText, sleepingMuted]} />
                    </ArrivalFade>
                  ) : null}
                </View>
              ) : null}
              {props.unsavedName ? <WorktreeUnsavedName name={props.unsavedName} /> : null}
            </View>
          </AgentAgedPressable>
          {childCount > 0 && onToggleLineage ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded: !view.lineageCollapsed }}
              accessibilityLabel={[childLabel, needYou].filter(Boolean).join(', ')}
              hitSlop={CHILDREN_HIT_SLOP}
              onPress={guardDragRelease(() => onToggleLineage({ row: item, view }))}
              style={({ pressed }) => [
                styles.children,
                { paddingLeft: spacing.lg + (depth + 1) * LINEAGE_STEP },
                pressed && styles.childrenPressed
              ]}
            >
              <Text style={[styles.childrenText, sleepingMuted]} numberOfLines={1}>
                {childLabel}
                {needYou ? (
                  <>
                    {' · '}
                    <Text style={styles.childrenNeedYou}>{needYou}</Text>
                  </>
                ) : null}
              </Text>
              {view.lineageCollapsed ? (
                <ChevronRight size={13} color={chevronColor} />
              ) : (
                <ChevronDown size={13} color={chevronColor} />
              )}
            </Pressable>
          ) : null}
        </View>
      )}
    </SwipeRowActions>
  )
}, areStructurallyEqual)

// Below the parent's 21 pt state lane, which starts 11 pt down, with a small gap.
const RAIL_PARENT_TOP = 11 + 21 + 6
const CHILDREN_HIT_SLOP = { top: 6, bottom: 6 } as const

const stylesSheet = themedStyleSheet((colors) => ({
  // Opaque on the page, so swipe actions stay hidden and the list scrolls cleanly under the bar.
  cell: { backgroundColor: colors.groupedPage },
  cellOnBase: { backgroundColor: colors.bgBase },
  // The desktop's open workspace, as the card rows mark it.
  cellActive: { backgroundColor: colors.bgPanel },
  faceLit: { backgroundColor: colors.bgRaised },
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
    fontWeight: '400',
    color: colors.textPrimary
  },
  titleUnread: { fontWeight: '500' },
  titleSleeping: { color: colors.textSleeping },
  sleepingMuted: { color: colors.textSleepingMuted },
  spacer: { flex: 1, minWidth: spacing.sm },
  faces: { flexDirection: 'row', alignItems: 'center', flexShrink: 0 },
  face: {
    width: 16,
    height: 16,
    borderRadius: 5,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.groupedPage
  },
  faceStacked: { marginLeft: -3 },
  more: { ...type.meta, marginLeft: 4, color: colors.textMuted },
  where: { ...type.rowSubtitle, color: colors.textMuted },
  // As tall with only a time in it as with a chat's name, which may come later.
  whereLine: {
    flexDirection: 'row',
    alignItems: 'baseline',
    minWidth: 0,
    minHeight: type.rowSubtitle.lineHeight
  },
  // The chat's name gives way early so the time after it always shows.
  session: { flexShrink: 1, maxWidth: '70%' },
  whereRest: { flexShrink: 1, minWidth: 0 },
  // Takes what the time leaves, so a long trouble word can't push the time out.
  trouble: { flex: 1, flexDirection: 'row', alignItems: 'baseline', minWidth: 0 },
  // The names before a host's trouble word truncate first, then the word itself.
  health: { flexShrink: 0, maxWidth: '100%', color: colors.statusAmber },
  healthAfterName: { maxWidth: '80%' },
  when: { marginLeft: 'auto', paddingLeft: spacing.sm, flexShrink: 0 },
  whenText: { ...type.meta, color: colors.textMuted },
  // Brand colour, toned down so a column of marks doesn't shout.
  toned: { opacity: 0.55 },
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

// Green is news: a workspace whose agents finished since you last opened it. Once read (its flag
// cleared on arrival, or by Read), a live workspace settles to the idle dot.
function settledStatus(status: WorktreeStatus | null, item: Worktree): WorktreeStatus | null {
  return (status === 'active' || status === 'done') && !item.unread ? 'inactive' : status
}
