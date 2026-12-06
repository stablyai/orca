import { memo } from 'react'
import { Bell, Eye, EyeOff, GitBranch, Pin, PinOff } from 'lucide-react-native'
import type { MobileRenderableRepoIcon } from '../../host-screen/host-screen-reply-schema'
import { triggerMediumImpact } from '../../platform/haptics/haptics'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { Text } from '../../ui/components/Text'
import { cn, MotionSurface, Pressable, View } from '../../ui/primitives'
import { pressFillStyle } from '../../ui/press'
import { useUiColors } from '../../ui/theme/use-ui-colors'
import { StatusBadge } from '../../ui/components/Badge'
import { ICON_STROKE } from '../../ui/icon'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type {
  WorkspaceListItem,
  Worktree,
  WorktreeRowView
} from '../workspace-list/workspace-list-types'
import type { WorktreeCardDetails } from '../../../../src/shared/worktree/row-display/card-properties'
import { isRemoteExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import type { AgentActivityDisplayMode } from '../../../../src/shared/ui-chrome/ui-chrome-types'
import type { WorktreeStatus } from '../../../../src/shared/worktree/row-display/worktree-status-rollup'
import { areStructurallyEqual } from '../catalog/structural-equality'
import { projectGroupRowIndent } from '../project-sections/project-group-indent'
import { getWorktreeMetaGlyphPresence } from './worktree-meta-glyph-presence'
import { MobileBotHomeRow } from '../../bots/MobileBotHomeRow'
import { MobileBotWorkerLine } from '../../bots/MobileBotChatRows'
import { botWorkspaceLineAgent } from '../../../../src/shared/bots/bot-sidebar-workspaces'
import { chatPaneKey } from '../../../../src/shared/agent-session/view/chat-pane-address'
import { BotLineAgentLogos } from './BotLineAgentLogos'
import { agentDotState } from '../agent-lineage/agent-row-display'
import { useNow } from '../../hooks/use-now'
import { BotLineAgentMore } from './BotLineAgentMore'
import { AgentSpinner } from '../../agents/presentation/AgentSpinner'
import { HostContextPill } from './HostContextPill'
import { HostKindIcon } from '../../components/icons/HostKindIcon'
import { MobileRepoIcon } from '../../components/icons/MobileRepoIcon'
import { WorktreeAgentList } from '../agent-lineage/presentation/WorktreeAgentList'
import { WorktreeMetaGlyphs, prStateColor } from './WorktreeMetaGlyphs'
import { PrStateIcon } from '../../source-control/review/status/PrStateIcon'
import { WorktreeUnsavedName } from './WorktreeUnsavedName'
import { WorktreeLineageToggle } from './WorktreeLineageToggle'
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
  // PR state colours are the review screens' domain palette.
  const domainColors = useMobileColors()
  const colors = useUiColors()
  const t = useMobileTranslation()
  // Only a bot's worker line reads the clock here; other rows leave ticking to their agent list.
  const now = useNow(30_000, Boolean(view.botWorkspace))
  // A bot worker line shows its own agents' state.
  const status = view.botFacts?.status ?? rowStatus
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
  const prColor = prStateColor(prState, domainColors)
  const hostAccessibilityLabel = [view.hostContextLabel, view.hostContextHealthLabel]
    .filter(Boolean)
    .join(', ')
  // Why: the desktop's compact card keeps an icon-only glyph for remote projects after the host badge goes.
  const showHostGlyph = !cardDetails.metaRow && isRemoteExecutionHostId(hostId)
  // A bot's worker line names its computer only when it isn't the bot's (the Bots list sets that).
  const showHostBadge = view.botWorkspace
    ? Boolean(view.hostContextLabel)
    : cardDetails.host && Boolean(view.hostContextLabel || view.hostContextHealthLabel)
  // A bot's worker line has no agent list, so one logo says who works there, as on the desktop.
  const lineAgent = view.botWorkspace
    ? botWorkspaceLineAgent(
        // Each host row is a pane of its own; provider subagents nest inside it, and parentPaneKey
        // is orchestration lineage (a bot's worker points at the bot's chat), not a subagent mark.
        // The state the row's agent list shows, so a stale "blocked" decays as it does there.
        (item.agents ?? []).map((agent) => ({
          agentType: agent.agentType,
          subagent: false,
          state: agentDotState(agent, now)
        }))
      )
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

  if (view.botChatLine) {
    return (
      <MobileBotWorkerLine
        item={item}
        view={view}
        facts={view.botChatLine}
        status={status}
        isReadOnly={isReadOnly}
        onPress={onPress}
        onLongPress={onLongPress}
      />
    )
  }

  if (view.botFacts) {
    return (
      <MobileBotHomeRow
        item={item}
        view={view}
        isReadOnly={isReadOnly}
        pairedHostId={pairedHostId}
        // The bot opens on its Home Chat, which no row under it lists.
        onPress={() => {
          const chat = view.botFacts?.line.chatSessionId
          if (chat && onAgentPress) {
            onAgentPress(item, chatPaneKey(chat))
          } else {
            onPress(item)
          }
        }}
        onLongPress={openActions}
        onToggle={onToggleLineage ? () => onToggleLineage({ row: item, view }) : undefined}
      />
    )
  }

  return (
    <SwipeRowActions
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
              background: colors.brand,
              foreground: colors.brandForeground,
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
              background: colors.mutedForeground,
              foreground: colors.brandForeground,
              onPress: () => onTogglePin(item)
            }
          : undefined
      }
    >
      {(guardPress, guardDragRelease) => (
        <Pressable
          disabled={isReadOnly}
          onPress={guardPress(() => onPress(item))}
          onLongPress={openActions}
          delayLongPress={400}
        >
          {({ pressed }) => (
            // Opaque, so a swipe's action shows only where the row has moved off it. The 2 pt left
            // edge is reserved on every row; the current workspace is a selected card (brand edge on
            // brand-subtle).
            <MotionSurface
              className={cn(
                'flex-row items-start border-l-2 py-3 pr-4',
                indent > 0 ? undefined : 'pl-4',
                item.isActive ? 'border-brand' : 'border-transparent',
                view.dimmed && 'opacity-60'
              )}
              style={{
                ...pressFillStyle(
                  pressed,
                  colors.fillPressed,
                  item.isActive ? colors.brandSubtle : colors.background
                ),
                ...(indent > 0 ? { paddingLeft: 16 + indent } : null)
              }}
            >
              <View className="mr-2 w-5 items-center gap-1 pt-1.5">
                <AgentSpinner status={status} workingMode={item.workingMode} />
                {item.unread && (
                  <View className="mt-0.5">
                    <Bell
                      strokeWidth={ICON_STROKE}
                      size={16}
                      color={colors.warning}
                      fill={colors.warning}
                    />
                  </View>
                )}
              </View>

              <View className="flex-1">
                <View className="flex-row items-center gap-2">
                  {showHostGlyph && (
                    <View
                      accessibilityLabel={
                        hostAccessibilityLabel ||
                        t('components.worktreeListRow.remoteHost', 'Remote host')
                      }
                    >
                      <HostKindIcon hostId={hostId} size={16} />
                    </View>
                  )}
                  {showRepoChip && (
                    <View
                      className="size-5 items-center justify-center rounded-sm bg-fill"
                      accessibilityLabel={t(
                        'components.worktreeListRow.project',
                        'Project {{repo}}',
                        { repo: item.repo }
                      )}
                    >
                      <MobileRepoIcon repoIcon={repoIcon} size={16} color={repoColor} />
                    </View>
                  )}
                  {lineAgent ? (
                    <BotLineAgentLogos
                      agent={lineAgent}
                      ringColor={item.isActive ? colors.brandSubtle : colors.background}
                    />
                  ) : null}
                  {lineAgent && lineAgent.others > 0 ? (
                    <BotLineAgentMore
                      others={lineAgent.others}
                      needsYou={lineAgent.othersNeedYou}
                    />
                  ) : null}
                  <Text
                    variant="body"
                    weight={item.unread ? 'bold' : 'semibold'}
                    tone={isReadOnly ? 'faint' : 'foreground'}
                    numberOfLines={1}
                    className="shrink"
                  >
                    {item.displayName || item.repo}
                  </Text>
                  {/* A bot's worker line has no room for PR marks; the desktop drops them there too. */}
                  {!view.botWorkspace && cardDetails.pr && item.linkedPR && (
                    <View className="h-5 flex-row items-center gap-1 rounded-sm bg-fill px-1.5">
                      <PrStateIcon state={prState} size={16} color={prColor} />
                      <Text
                        variant="caption"
                        weight="medium"
                        tone="inherit"
                        style={{ color: prColor }}
                      >
                        #{item.linkedPR.number}
                      </Text>
                    </View>
                  )}
                  {isFolderWorkspace && !view.botFacts && (
                    <StatusBadge label={t('components.worktreeListRow.folder', 'Folder')} />
                  )}
                  <WorktreeMetaGlyphs
                    presence={{
                      ...getWorktreeMetaGlyphPresence(item, cardDetails),
                      ...(view.botWorkspace ? { gitLabMR: false } : {})
                    }}
                  />
                  {item.liveTerminalCount > 0 ? (
                    <Text variant="footnote" tone="muted" className="ml-auto">
                      {item.liveTerminalCount}
                    </Text>
                  ) : null}
                </View>
                {showMetaRow && (
                  <View className="mt-0.5 flex-row items-center gap-1">
                    {lineageDepth > 0 && !view.botWorkspace && (
                      <View className="h-5 flex-row items-center gap-1 rounded-sm bg-fill px-1.5">
                        <GitBranch
                          strokeWidth={ICON_STROKE}
                          size={16}
                          color={colors.mutedForeground}
                        />
                        <Text variant="caption" weight="medium" tone="muted">
                          {t('components.worktreeListRow.child', 'Child')}
                        </Text>
                      </View>
                    )}
                    {showHostBadge ? (
                      <HostContextPill
                        hostId={hostId}
                        label={view.hostContextLabel}
                        healthLabel={view.hostContextHealthLabel}
                      />
                    ) : null}
                    {/* Show repo identity only outside grouping/title-chip cases; Folder fallback matches desktop. */}
                    {showRepoInMetaRow && (
                      <>
                        <MobileRepoIcon repoIcon={repoIcon} size={16} color={repoColor} />
                        <Text
                          variant="footnote"
                          tone="muted"
                          numberOfLines={1}
                          className="max-w-[100px]"
                        >
                          {item.repo}
                        </Text>
                      </>
                    )}
                    {cardDetails.identity && (
                      // Why: path takes only leftover space so badges truncate last.
                      <Text variant="mono" tone="muted" numberOfLines={1} className="flex-1">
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
                  />
                ) : null}
                {count > 0 && onToggleLineage ? (
                  <WorktreeLineageToggle
                    count={count}
                    collapsed={view.lineageCollapsed === true}
                    onPress={guardDragRelease(() => onToggleLineage({ row: item, view }))}
                  />
                ) : null}
              </View>
            </MotionSurface>
          )}
        </Pressable>
      )}
    </SwipeRowActions>
  )
}

export const WorktreeListRow = memo(WorktreeListRowComponent, areStructurallyEqual)
