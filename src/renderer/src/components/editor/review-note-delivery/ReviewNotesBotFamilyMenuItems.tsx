import React, { useMemo } from 'react'
import type { Bot } from '#shared/bot-types'
import { formatBotItemNumber } from '#shared/bots/items/bot-items'
import {
  canonicalExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import type { Worktree } from '#shared/worktree/types'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { agentStateLabel } from '@/lib/agent-status/presentation/agent-state-label'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { BotAvatar } from '@/components/bots/avatars/BotAvatar'
import { useBotOwnChatTree } from '@/components/bots/chat-tree/use-bot-chat-tree'
import { useBotItems } from '@/components/bots/items/list/use-bot-items'
import { useBotWorkerWorkspaces } from '@/components/bots/work/use-bot-worker-statuses'
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { agentSendDisabledReasonLabel } from '@/lib/agent-session/messaging/agent-send-disabled-reason-label'
import {
  collectSiblingWorkspaces,
  deriveParentBotSendTarget,
  resolveBotItemForWorktree,
  resolveParentBotRoutingReadState,
  type ParentBotNotesSendTarget,
  type SiblingNotesSendAgentTarget
} from '@/lib/agent-session/messaging/bot-family-notes-send-targets'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { selectSendApprovalGuardEnvironmentIds } from '@/runtime/hosts/capabilities/send-approval-guard-hosts'
import { useStructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-name-observation'
import { useRuntimeStatusByEnvironmentId } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  collectChatTreeRunningWorktreeIdentitiesKey,
  createExtraWorktreesSelector,
  createSiblingTargetsSelector,
  selectKnownWorkspaceHostIdsKey,
  type SiblingTargetRow
} from './review-notes-bot-family-selectors'

const MAX_INLINE_SIBLING_TARGETS = 6
const INLINE_SIBLING_TARGETS_WHEN_OVERFLOW = 5

export function ReviewNotesBotFamilyMenuItems({
  bot,
  home,
  sourceWorktreeId,
  sourceWorktreeHostId,
  sourceOrcaHostId,
  hasCurrentTargets,
  hasPrompt,
  onSendToParentBot,
  onSendToSibling
}: {
  bot: Bot
  home: FolderWorkspace
  sourceWorktreeId: string
  sourceWorktreeHostId: Worktree['hostId']
  sourceOrcaHostId: ExecutionHostId
  hasCurrentTargets: boolean
  hasPrompt: boolean
  onSendToParentBot: (target: ParentBotNotesSendTarget) => void
  onSendToSibling: (target: SiblingNotesSendAgentTarget) => void
}): React.JSX.Element {
  const hostOffline = useBotHostOffline(bot.hostId)
  const chatTree = useBotOwnChatTree(bot)
  const itemsRead = useBotItems(bot)
  const loadedChatTree = chatTree.state === 'ready' ? chatTree : null
  const routingState = resolveParentBotRoutingReadState(chatTree.state, itemsRead.state)

  const knownHostIdsKey = useAppStoreFields(
    ['worktreesByRepo', 'detectedWorktreesByRepo', 'folderWorkspaces'],
    (state) => selectKnownWorkspaceHostIdsKey(state, sourceWorktreeId)
  )
  const source = useMemo(
    () => ({
      worktreeId: sourceWorktreeId,
      hostId: sourceOrcaHostId,
      botHostId: bot.hostId,
      knownHostIds: knownHostIdsKey
        .split('\0')
        .flatMap((hostId) => canonicalExecutionHostId(hostId) ?? [])
    }),
    [sourceWorktreeId, sourceOrcaHostId, bot.hostId, knownHostIdsKey]
  )

  const linkedItem = useMemo(
    () => resolveBotItemForWorktree(source, itemsRead.read?.items, loadedChatTree),
    [source, itemsRead.read?.items, loadedChatTree]
  )

  const parentBotTarget = useMemo(
    () =>
      deriveParentBotSendTarget({
        bot,
        source,
        chatTree: loadedChatTree,
        linkedItem,
        hostOffline,
        routingState
      }),
    [bot, source, loadedChatTree, linkedItem, hostOffline, routingState]
  )

  const { childWorktrees, lineageChildrenByParentIdentity } = useBotWorkerWorkspaces(bot, home)

  // Include running workers dispatched to workspaces outside the bot's home folder.
  const chatTreeRunningWorktreeIdentitiesKey = useMemo(
    () =>
      collectChatTreeRunningWorktreeIdentitiesKey({
        chats: chatTree.chats,
        sourceWorktreeId,
        sourceHostId: sourceWorktreeHostId,
        botHostId: bot.hostId
      }),
    [chatTree.chats, sourceWorktreeId, sourceWorktreeHostId, bot.hostId]
  )

  const selectExtraWorktrees = useMemo(
    () => createExtraWorktreesSelector(chatTreeRunningWorktreeIdentitiesKey),
    [chatTreeRunningWorktreeIdentitiesKey]
  )
  const extraWorktrees = useAppStoreFields(
    [
      'activeWorktreeId',
      'activeWorkspaceExecutionHostId',
      'worktreesByRepo',
      'folderWorkspaces',
      'detectedWorktreesByRepo',
      'floatingWorkspacePath',
      'repos',
      'projectGroups'
    ],
    selectExtraWorktrees
  )

  const siblingWorktrees = useMemo(
    () =>
      collectSiblingWorkspaces({
        sourceWorktreeId,
        sourceHostId: sourceWorktreeHostId,
        childWorktrees,
        lineageChildrenByParentIdentity,
        extraWorktrees
      }),
    [
      sourceWorktreeId,
      sourceWorktreeHostId,
      childWorktrees,
      lineageChildrenByParentIdentity,
      extraWorktrees
    ]
  )

  const chatNames = useStructuredChatTabNames()
  const runtimeStatuses = useRuntimeStatusByEnvironmentId()
  const guardIds = selectSendApprovalGuardEnvironmentIds(runtimeStatuses)
  const selectSiblingTargets = useMemo(
    () => createSiblingTargetsSelector(siblingWorktrees, chatNames, guardIds),
    [siblingWorktrees, chatNames, guardIds]
  )

  const siblingRows = useAppStoreFields(
    [
      'agentStatusEpoch',
      'agentStatusByPaneKey',
      'migrationUnsupportedByPtyId',
      'tabsByWorktree',
      'unifiedTabsByWorktree',
      'terminalLayoutsByTabId',
      'ptyIdsByTabId',
      'runtimePaneTitlesByTabId',
      'repos',
      'settings',
      'worktreesByRepo',
      'detectedWorktreesByRepo',
      'folderWorkspaces',
      'projectGroups',
      'restoredRuntimeHostIdByWorkspaceSessionKey',
      'activeWorktreeId',
      'activeWorkspaceExecutionHostId',
      'runtimeEnvironments',
      'runtimeEnvironmentCatalogHydrated',
      'removedRuntimeEnvironmentIds'
    ],
    selectSiblingTargets
  )

  return (
    <ReviewNotesBotFamilyMenuSections
      parentBotTarget={parentBotTarget}
      siblingRows={siblingRows}
      hasCurrentTargets={hasCurrentTargets}
      hasPrompt={hasPrompt}
      onSendToParentBot={onSendToParentBot}
      onSendToSibling={onSendToSibling}
    />
  )
}

export function ReviewNotesBotFamilyMenuSections({
  parentBotTarget,
  siblingRows,
  hasCurrentTargets,
  hasPrompt,
  onSendToParentBot,
  onSendToSibling
}: {
  parentBotTarget: ParentBotNotesSendTarget
  siblingRows: readonly SiblingTargetRow[]
  hasCurrentTargets: boolean
  hasPrompt: boolean
  onSendToParentBot: (target: ParentBotNotesSendTarget) => void
  onSendToSibling: (target: SiblingNotesSendAgentTarget) => void
}): React.JSX.Element {
  const t = useTranslate()
  const overflow = siblingRows.length > MAX_INLINE_SIBLING_TARGETS
  const inlineSiblings = overflow
    ? siblingRows.slice(0, INLINE_SIBLING_TARGETS_WHEN_OVERFLOW)
    : siblingRows
  const overflowSiblings = overflow ? siblingRows.slice(INLINE_SIBLING_TARGETS_WHEN_OVERFLOW) : []

  return (
    <>
      {hasCurrentTargets ? <DropdownMenuSeparator /> : null}
      <DropdownMenuLabel>
        {t('components.editor.reviewNotesSendMenu.parentBot', 'Parent bot')}
      </DropdownMenuLabel>
      <ParentBotTargetMenuItem
        target={parentBotTarget}
        disabled={!hasPrompt || parentBotTarget.status !== 'eligible'}
        onSend={onSendToParentBot}
      />
      {siblingRows.length > 0 ? (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>
            {t('components.editor.reviewNotesSendMenu.otherChildSessions', 'Other child sessions')}
          </DropdownMenuLabel>
          {inlineSiblings.map(({ target, dotState }) => (
            <SiblingAgentTargetMenuItem
              key={`${target.targetHostId ?? LOCAL_EXECUTION_HOST_ID}:${target.targetWorktreeId}:${target.paneKey}`}
              target={target}
              dotState={dotState}
              disabled={!hasPrompt || target.status !== 'eligible'}
              onSend={onSendToSibling}
            />
          ))}
          {overflowSiblings.length > 0 ? (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                {t(
                  'components.editor.reviewNotesSendMenu.moreSessions',
                  'More sessions ({{count}})',
                  {
                    count: overflowSiblings.length
                  }
                )}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent scrollable className="min-w-[240px]">
                {overflowSiblings.map(({ target, dotState }) => (
                  <SiblingAgentTargetMenuItem
                    key={`${target.targetHostId ?? LOCAL_EXECUTION_HOST_ID}:${target.targetWorktreeId}:${target.paneKey}`}
                    target={target}
                    dotState={dotState}
                    disabled={!hasPrompt || target.status !== 'eligible'}
                    onSend={onSendToSibling}
                  />
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          ) : null}
        </>
      ) : null}
    </>
  )
}

function ParentBotTargetMenuItem({
  target,
  disabled,
  onSend
}: {
  target: ParentBotNotesSendTarget
  disabled: boolean
  onSend: (target: ParentBotNotesSendTarget) => void
}): React.JSX.Element {
  const t = useTranslate()
  const disabledReason =
    target.status === 'disabled' && target.disabledReason
      ? agentSendDisabledReasonLabel(target.disabledReason, t)
      : undefined
  const dotState =
    target.status === 'disabled'
      ? 'idle'
      : target.liveState === 'replying'
        ? 'working'
        : target.liveState === 'needs-you'
          ? 'waiting'
          : 'idle'

  const itemTag = target.linkedItem ? formatBotItemNumber(target.linkedItem.number) : null
  const secondaryText = disabledReason
    ? disabledReason
    : [
        ...(itemTag ? [itemTag] : []),
        target.chatTitle,
        ...(target.liveState === 'replying'
          ? [t('components.editor.reviewNotesSendMenu.queuesNext', 'Queues next')]
          : target.liveState === 'needs-you'
            ? [t('components.editor.reviewNotesSendMenu.needsYou', 'Needs you')]
            : [])
      ].join(' · ')

  const tooltip = disabledReason
    ? disabledReason
    : target.linkedItem
      ? `${target.bot.name} · ${formatBotItemNumber(target.linkedItem.number)} ${target.linkedItem.title} (${target.chatTitle})`
      : `${target.bot.name} · ${target.chatTitle}`

  return (
    <DropdownMenuItem
      variant="create"
      disabled={disabled}
      onSelect={() => onSend(target)}
      title={tooltip}
      className="min-w-[240px]"
    >
      <AgentStateDot
        state={dotState}
        size="sm"
        className="shrink-0"
        title={disabledReason ? null : undefined}
      />
      <BotAvatar bot={target.bot} className="size-4 shrink-0 rounded-[4px] text-3xs" />
      <span className="grid max-w-[300px] min-w-0 flex-1 text-left">
        <span className="truncate">{target.bot.name}</span>
        <span className="text-2xs truncate font-normal text-muted-foreground">{secondaryText}</span>
      </span>
    </DropdownMenuItem>
  )
}

function SiblingAgentTargetMenuItem({
  target,
  dotState,
  disabled,
  onSend
}: {
  target: SiblingNotesSendAgentTarget
  dotState: SiblingTargetRow['dotState']
  disabled: boolean
  onSend: (target: SiblingNotesSendAgentTarget) => void
}): React.JSX.Element {
  const t = useTranslate()
  const typeLabel = formatAgentTypeLabel(target.agentType)
  const tabTitle = target.tabTitle.trim()
  const primary = tabTitle || typeLabel
  const disabledReason =
    target.status === 'disabled' && target.disabledReason
      ? agentSendDisabledReasonLabel(target.disabledReason, t)
      : undefined
  const secondaryParts = [
    ...(tabTitle && tabTitle !== typeLabel ? [typeLabel] : []),
    target.workspaceLabel,
    disabledReason ?? agentStateLabel(dotState, t)
  ]
  return (
    <DropdownMenuItem
      variant="create"
      disabled={disabled}
      onSelect={() => onSend(target)}
      title={disabledReason ?? `${primary} · ${target.workspaceLabel}`}
      className="min-w-[240px]"
    >
      <AgentStateDot
        state={dotState}
        size="sm"
        className="shrink-0"
        title={disabledReason ? null : undefined}
      />
      <AgentTypeIcon agentType={target.agentType} size={14} />
      <span className="grid max-w-[300px] min-w-0 flex-1 text-left">
        <span className="truncate">{primary}</span>
        <span className="text-2xs truncate font-normal text-muted-foreground">
          {secondaryParts.join(' · ')}
        </span>
      </span>
    </DropdownMenuItem>
  )
}
