import { memo } from 'react'
import {
  Bell,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  GitBranch,
  Pin,
  PinOff
} from 'lucide-react-native'
import { Pressable, Text, View } from 'react-native'
import type { MobileRenderableRepoIcon } from '../../host-screen/host-screen-reply-schema'
import { triggerMediumImpact } from '../../platform/haptics/haptics'
import { spacing } from '../../theme/mobile-theme'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type {
  WorkspaceListItem,
  Worktree,
  WorktreeRowView
} from '../workspace-list/workspace-list-types'
import type { WorktreeCardDetails } from '#shared/worktree/row-display/card-properties'
import { isRemoteExecutionHostId } from '#shared/execution-host/execution-host'
import type { AgentActivityDisplayMode } from '#shared/ui-chrome/ui-chrome-types'
import type { WorktreeStatus } from '#shared/worktree/row-display/worktree-status-rollup'
import { areStructurallyEqual } from '../catalog/structural-equality'
import { projectGroupRowIndent } from '../project-sections/project-group-indent'
import { isWorktreeActive } from '../workspace-list/workspace-row-filtering'
import { getWorktreeMetaGlyphPresence } from './worktree-meta-glyph-presence'
import { MobileBotHomeRow } from '../../bots/MobileBotHomeRow'
import { MobileBotWorkerLine } from '../../bots/chat-tree/MobileBotChatRows'
import { groupBotLineAgents } from '#shared/bots/sidebar/bot-sidebar-workspaces'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { BotLineAgentLogos } from './BotLineAgentLogos'
import {
  MobileAgentHostContext,
  mobileAgentHostKey,
  useMobileAgentHostScope
} from '../../agents/mobile-agent-host-context'
import { BotLineAgentMore } from './BotLineAgentMore'
import { AgentSpinner } from '../../agents/presentation/AgentSpinner'
import { HostContextPill } from './HostContextPill'
import { HostKindIcon } from '../../components/icons/HostKindIcon'
import { MobileRepoIcon } from '../../components/icons/MobileRepoIcon'
import { WorktreeAgentList } from '../agent-lineage/presentation/WorktreeAgentList'
import { WorktreeMetaGlyphs, prStateColor } from './WorktreeMetaGlyphs'
import { worktreeListRowStylesSheet } from './worktree-list-row-styles'
import { PrStateIcon } from '../../source-control/review/status/PrStateIcon'
import { WorktreeUnsavedName } from './WorktreeUnsavedName'
import { SwipeRowActions } from '../../components/list/SwipeRowActions'

type Props = {
  item: Worktree
  view: WorktreeRowView
  isReadOnly: boolean
  repoColor: string
  repoIcon?: MobileRenderableRepoIcon | null
  // Grouped repo header already identifies project; omit duplicate icon/name on each row.
  hideRepo?: boolean
  /** What the desktop's shared Card layout and properties show, and where identity goes. */
  cardDetails: WorktreeCardDetails
  agentActivityDisplayMode: AgentActivityDisplayMode
  /** Null until a live read says (rows from the phone's store carry no agent state). */
  status: WorktreeStatus | null
  /** The finger has stayed on the row, a moment before its tap ends. */
  onPressIn?: (item: Worktree) => void
  onPress: (item: Worktree) => void
  onAgentPress?: (item: Worktree, paneKey: string) => void
  statusLive?: boolean
  onLongPress?: (item: Worktree) => void
  onToggleLineage?: (item: WorkspaceListItem) => void
  /** A bot row's "2 new": opens the bot's new threads. */
  /** A rename the desktop hasn't taken yet; the row keeps its real name and points to this one. */
  unsavedName?: string
  /** The paired computer, for a bot row's usage-limit stops. */
  pairedHostId?: string | null
  /** Swipe right marks it read or unread; absent where that can't be written. */
  onToggleRead?: (item: Worktree) => void
  /** Swipe left pins or unpins it. */
  pinned?: boolean
  onTogglePin?: (item: Worktree) => void
}

function WorktreeListRowComponent({
  item,
  view,
  isReadOnly,
  repoColor,
  repoIcon,
  hideRepo = false,
  cardDetails,
  agentActivityDisplayMode,
  status: rowStatus,
  onPressIn,
  onPress,
  onAgentPress,
  statusLive,
  onLongPress,
  onToggleLineage,
  unsavedName,
  pairedHostId = null,
  onToggleRead,
  pinned = false,
  onTogglePin
}: Props) {
  const colors = useMobileColors()
  const styles = useThemedStyles(worktreeListRowStylesSheet)
  const t = useMobileTranslation()
  const contextHost = useMobileAgentHostScope()
  // A bot worker line shows its own agents' state.
  const status = view.botFacts?.status ?? rowStatus
  const isSleeping = status !== null && !isWorktreeActive(item)
  // A paused bot's rows already fade whole; dimming their text too would double it.
  const dimSleeping = isSleeping && !view.dimmed
  const sleepingMuted = dimSleeping ? styles.textSleepingMuted : null
  const sleepingMutedColor = dimSleeping ? colors.textSleepingMuted : undefined
  const lineageToggleColor = sleepingMutedColor ?? colors.textSecondary
  const isFolderWorkspace = item.workspaceKind === 'folder-workspace'
  const folderMeta =
    item.comment?.trim() || item.path || t('components.worktreeListRow.folder', 'Folder')
  const metaText =
    view.botFacts?.statusLine ??
    (isFolderWorkspace ? folderMeta : item.branch.replace(/^refs\/heads\//, ''))
  const lineageDepth = Math.max(0, view.lineageDepth ?? 0)
  const indent = projectGroupRowIndent(item, view) + lineageDepth * 18
  const count = view.lineageChildCount ?? 0
  const shouldHideRepo = hideRepo && !view.showProjectName
  const showRepoChip = cardDetails.repoInTitle && !shouldHideRepo && !isFolderWorkspace
  const showRepoInMetaRow = !cardDetails.repoInTitle && !shouldHideRepo
  const hostId = view.hostContextHostId ?? item.hostId
  const prState = item.linkedPR?.state ?? ''
  const prColor = prStateColor(prState, colors)
  const hostAccessibilityLabel = [view.hostContextLabel, view.hostContextHealthLabel]
    .filter(Boolean)
    .join(', ')
  // Why: the desktop's compact card keeps an icon-only glyph for remote projects after the host badge goes.
  const showHostGlyph = !cardDetails.metaRow && isRemoteExecutionHostId(hostId)
  // A bot's worker line names its computer only when it isn't the bot's (the Bots list sets that).
  const showHostBadge = view.botWorkspace
    ? Boolean(view.hostContextLabel)
    : cardDetails.host && Boolean(view.hostContextLabel || view.hostContextHealthLabel)
  // Each host row is a pane. Provider subagents nest inside it.
  const lineAgent =
    view.botWorkspace && !view.botChatLine && !view.botFacts
      ? groupBotLineAgents(item.agents ?? [])
      : null
  // Why: like the desktop, skip a blank meta lane when every part of it is off.
  const showMetaRow =
    cardDetails.metaRow &&
    (lineageDepth > 0 || showHostBadge || showRepoInMetaRow || cardDetails.identity)
  // Agent rows take their own taps, so they share the card's long-press menu.
  const openActions = onLongPress
    ? () => {
        triggerMediumImpact()
        onLongPress(item)
      }
    : undefined

  const agentHost = mobileAgentHostKey(pairedHostId ?? contextHost, hostId)
  if (view.botChatLine) {
    return (
      <MobileAgentHostContext.Provider value={agentHost}>
        <MobileBotWorkerLine
          item={item}
          view={view}
          facts={view.botChatLine}
          status={status}
          sleeping={isSleeping}
          isReadOnly={isReadOnly}
          onPress={onPress}
          onLongPress={onLongPress}
        />
      </MobileAgentHostContext.Provider>
    )
  }

  if (view.botFacts) {
    return (
      <MobileAgentHostContext.Provider value={agentHost}>
        <MobileBotHomeRow
          item={item}
          view={view}
          isReadOnly={isReadOnly}
          pairedHostId={pairedHostId}
          // Open the chat the row previews when it names a side chat or thread; otherwise Home Chat.
          onPress={(previewPaneKey) => {
            const targetPaneKey =
              previewPaneKey ??
              (view.botFacts?.line.chatSessionId
                ? chatPaneKey(view.botFacts.line.chatSessionId)
                : undefined)
            if (targetPaneKey && onAgentPress) {
              onAgentPress(item, targetPaneKey)
            } else {
              onPress(item)
            }
          }}
          onLongPress={openActions}
          onToggle={onToggleLineage ? () => onToggleLineage({ row: item, view }) : undefined}
        />
      </MobileAgentHostContext.Provider>
    )
  }

  return (
    <MobileAgentHostContext.Provider value={agentHost}>
      <SwipeRowActions
        inMenu={openActions !== undefined}
        enabled={!isReadOnly}
        leading={
          onToggleRead
            ? {
                label: item.unread
                  ? t('agents.swipe.read', 'Read')
                  : t('agents.swipe.unread', 'Unread'),
                accessibilityLabel: item.unread
                  ? t('hostScreen.hostScreenOverlays.markRead', 'Mark as read')
                  : t('hostScreen.hostScreenOverlays.markUnread', 'Mark as unread'),
                icon: item.unread ? Eye : EyeOff,
                background: colors.accentBlue,
                foreground: colors.onAccent,
                onPress: () => onToggleRead(item)
              }
            : undefined
        }
        trailing={
          onTogglePin
            ? {
                label: pinned
                  ? t('hostScreen.hostScreenOverlays.unpin', 'Unpin')
                  : t('hostScreen.hostScreenOverlays.pin', 'Pin'),
                accessibilityLabel: pinned
                  ? t('hostScreen.hostScreenOverlays.unpin', 'Unpin')
                  : t('hostScreen.hostScreenOverlays.pin', 'Pin'),
                icon: pinned ? PinOff : Pin,
                background: colors.textMuted,
                foreground: colors.onAccent,
                onPress: () => onTogglePin(item)
              }
            : undefined
        }
      >
        {(guardPress, guardDragRelease) => (
          <Pressable
            style={({ pressed }) => [
              styles.worktreeRow,
              indent > 0 && { paddingLeft: spacing.lg + indent },
              item.isActive && styles.worktreeRowActive,
              view.dimmed && styles.worktreeRowDimmed,
              pressed &&
                (item.isActive ? styles.worktreeRowActivePressed : styles.worktreeRowPressed)
            ]}
            disabled={isReadOnly}
            onPressIn={() => onPressIn?.(item)}
            onPress={guardPress(() => onPress(item))}
            onLongPress={openActions}
            delayLongPress={400}
          >
            <View style={styles.indicatorCol}>
              <AgentSpinner status={status} workingMode={item.workingMode} sleeping={isSleeping} />
              {item.unread && (
                <Bell
                  size={10}
                  color={colors.statusAmber}
                  fill={colors.statusAmber}
                  style={styles.unreadBell}
                />
              )}
            </View>

            <View style={styles.worktreeMain}>
              <View style={styles.worktreeNameRow}>
                {showHostGlyph && (
                  <View
                    accessibilityLabel={
                      hostAccessibilityLabel ||
                      t('components.worktreeListRow.remoteHost', 'Remote host')
                    }
                  >
                    <HostKindIcon hostId={hostId} size={11} color={sleepingMutedColor} />
                  </View>
                )}
                {showRepoChip && (
                  <View
                    style={styles.repoChip}
                    accessibilityLabel={t(
                      'components.worktreeListRow.project',
                      'Project {{repo}}',
                      {
                        repo: item.repo
                      }
                    )}
                  >
                    <MobileRepoIcon repoIcon={repoIcon} size={11} color={repoColor} />
                  </View>
                )}
                {lineAgent ? (
                  <BotLineAgentLogos
                    agent={lineAgent}
                    ringColor={item.isActive ? colors.bgPanel : colors.bgBase}
                  />
                ) : null}
                {lineAgent && lineAgent.others.length > 0 ? (
                  <BotLineAgentMore agents={lineAgent.others} />
                ) : null}
                <Text
                  style={[
                    styles.worktreeName,
                    dimSleeping && styles.worktreeNameSleeping,
                    item.unread && styles.worktreeNameUnread,
                    isReadOnly && styles.textReadOnly
                  ]}
                  numberOfLines={1}
                >
                  {item.displayName || item.repo}
                </Text>
                {/* A bot's worker line has no room for PR marks; the desktop drops them there too. */}
                {!view.botWorkspace && cardDetails.pr && item.linkedPR && (
                  <View style={styles.prBadge}>
                    <PrStateIcon state={prState} size={10} color={prColor} />
                    <Text
                      style={[styles.prNumber, isSleeping ? sleepingMuted : { color: prColor }]}
                    >
                      #{item.linkedPR.number}
                    </Text>
                  </View>
                )}
                {isFolderWorkspace && !view.botFacts && (
                  <View style={styles.folderBadge}>
                    <Text style={[styles.folderBadgeText, sleepingMuted]}>
                      {t('components.worktreeListRow.folder', 'Folder')}
                    </Text>
                  </View>
                )}
                <WorktreeMetaGlyphs
                  color={sleepingMutedColor}
                  presence={{
                    ...getWorktreeMetaGlyphPresence(item, cardDetails),
                    ...(view.botWorkspace ? { gitLabMR: false } : {})
                  }}
                />
                {item.liveTerminalCount > 0 ? (
                  <Text style={[styles.terminalCount, sleepingMuted]}>
                    {item.liveTerminalCount}
                  </Text>
                ) : null}
              </View>
              {showMetaRow && (
                <View style={styles.worktreeMetaRow}>
                  {lineageDepth > 0 && !view.botWorkspace && (
                    <View style={styles.childBadge}>
                      <GitBranch size={10} color={sleepingMutedColor ?? colors.textMuted} />
                      <Text style={[styles.childBadgeText, sleepingMuted]}>
                        {t('components.worktreeListRow.child', 'Child')}
                      </Text>
                    </View>
                  )}
                  {showHostBadge ? (
                    <HostContextPill
                      hostId={hostId}
                      label={view.hostContextLabel}
                      healthLabel={view.hostContextHealthLabel}
                      sleeping={dimSleeping}
                    />
                  ) : null}
                  {/* Show repo identity only outside grouping/title-chip cases; Folder fallback matches desktop. */}
                  {showRepoInMetaRow && (
                    <>
                      <MobileRepoIcon repoIcon={repoIcon} size={11} color={repoColor} />
                      <Text style={[styles.repoName, sleepingMuted]} numberOfLines={1}>
                        {item.repo}
                      </Text>
                    </>
                  )}
                  {cardDetails.identity && (
                    <Text style={[styles.branchName, sleepingMuted]} numberOfLines={1}>
                      {metaText}
                    </Text>
                  )}
                </View>
              )}
              {unsavedName ? <WorktreeUnsavedName name={unsavedName} /> : null}
              {/* Match desktop agent activity only; plain terminal shell-output tails stay hidden. */}
              {!view.botWorkspace &&
              cardDetails.inlineAgents &&
              item.agents &&
              item.agents.length > 0 ? (
                <WorktreeAgentList
                  agents={item.agents}
                  unvisited={item.unread}
                  statusLive={statusLive}
                  isReadOnly={isReadOnly}
                  onAgentPress={
                    onAgentPress
                      ? (paneKey) => guardPress(() => onAgentPress(item, paneKey))()
                      : undefined
                  }
                  onAgentLongPress={openActions}
                  fullList={agentActivityDisplayMode === 'full'}
                  sleeping={dimSleeping}
                />
              ) : null}
              {count > 0 && onToggleLineage ? (
                <Pressable
                  style={({ pressed }) => [
                    styles.lineageToggle,
                    pressed && styles.lineageTogglePressed
                  ]}
                  hitSlop={LINEAGE_TOGGLE_HIT_SLOP}
                  accessibilityRole="button"
                  aria-expanded={!view.lineageCollapsed}
                  onPress={(event) => {
                    event.stopPropagation()
                    guardDragRelease(() => onToggleLineage({ row: item, view }))()
                  }}
                >
                  <GitBranch size={12} color={lineageToggleColor} />
                  <Text style={[styles.lineageToggleText, sleepingMuted]}>
                    {count === 1
                      ? t('components.worktreeListRow.children_one', '{{count}} child', { count })
                      : t('components.worktreeListRow.children_other', '{{count}} children', {
                          count
                        })}
                  </Text>
                  {view.lineageCollapsed ? (
                    <ChevronRight size={12} color={lineageToggleColor} />
                  ) : (
                    <ChevronDown size={12} color={lineageToggleColor} />
                  )}
                </Pressable>
              ) : null}
            </View>
          </Pressable>
        )}
      </SwipeRowActions>
    </MobileAgentHostContext.Provider>
  )
}

export const WorktreeListRow = memo(WorktreeListRowComponent, areStructurallyEqual)

// Grows the 20 pt pill to a 44 pt target without pushing the row apart.
const LINEAGE_TOGGLE_HIT_SLOP = { top: 12, bottom: 12, left: 8, right: 8 } as const
