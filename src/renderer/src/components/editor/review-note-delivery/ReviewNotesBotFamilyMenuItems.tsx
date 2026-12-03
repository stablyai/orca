import React, { useMemo } from 'react'
import { shallow } from 'zustand/shallow'
import type { Bot } from '../../../../../shared/bot-types'
import { formatBotItemNumber } from '../../../../../shared/bots/bot-items'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { formatAgentTypeLabel } from '../../../../../shared/agent-status/presentation/agent-type-label'
import { AgentStateDot, agentStateLabel } from '@/components/agent/status/AgentStateDot'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { BotAvatar } from '@/components/bots/BotAvatar'
import { useBotOwnChatTree } from '@/components/bots/use-bot-chat-tree'
import { useBotItems } from '@/components/bots/items/use-bot-items'
import { useBotWorkerWorkspaces } from '@/components/bots/use-bot-worker-statuses'
import {
  selectLiveAgentStatusEntriesForWorktree,
  selectTerminalLayoutsForWorktree
} from '@/components/sidebar/workspace-card/activity/worktree-agent-row-selectors'
import {
  selectLivePtyIdsForWorktree,
  selectRuntimePaneTitlesForWorktree
} from '@/components/sidebar/workspace-card/activity/worktree-card-status-inputs'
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
  deriveSiblingWorktreeSendTargets,
  resolveBotItemForWorktree,
  type ParentBotNotesSendTarget,
  type SiblingNotesSendAgentTarget
} from '@/lib/agent-session/messaging/bot-family-notes-send-targets'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { selectSendApprovalGuardEnvironmentIds } from '@/runtime/hosts/capabilities/send-approval-guard-hosts'
import { getStructuredChatTabNames } from '@/runtime/native-chat/naming/structured-chat-name-observation'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStateValueWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { selectKnownWorktreeById } from '@/store/workspaces/selection/known-worktree-selection'

const MAX_INLINE_SIBLING_TARGETS = 6
const INLINE_SIBLING_TARGETS_WHEN_OVERFLOW = 5

type SiblingTargetRow = {
  target: SiblingNotesSendAgentTarget
  dotState: 'working' | 'waiting' | 'permission' | 'idle'
}

export function ReviewNotesBotFamilyMenuItems({
  bot,
  home,
  sourceWorktreeId,
  sourceWorktreeHostId,
  hasCurrentTargets,
  hasPrompt,
  onSendToParentBot,
  onSendToSibling
}: {
  bot: Bot
  home: FolderWorkspace
  sourceWorktreeId: string
  sourceWorktreeHostId: Worktree['hostId']
  hasCurrentTargets: boolean
  hasPrompt: boolean
  onSendToParentBot: (target: ParentBotNotesSendTarget) => void
  onSendToSibling: (target: SiblingNotesSendAgentTarget) => void
}): React.JSX.Element {
  const hostOffline = useBotHostOffline(bot.hostId)
  const chatTree = useBotOwnChatTree(bot)
  const itemsRead = useBotItems(bot)

  const linkedItem = useMemo(
    () => resolveBotItemForWorktree(sourceWorktreeId, itemsRead.read?.items, chatTree),
    [sourceWorktreeId, itemsRead.read?.items, chatTree]
  )

  const parentBotTarget = useMemo(
    () =>
      deriveParentBotSendTarget({
        bot,
        sourceWorktreeId,
        chatTree,
        linkedItem,
        hostOffline
      }),
    [bot, sourceWorktreeId, chatTree, linkedItem, hostOffline]
  )

  const { childWorktrees, lineageChildrenByParentIdentity } = useBotWorkerWorkspaces(home)

  // Include running workers dispatched to workspaces outside the bot's home folder.
  const chatTreeRunningWorktreeIdsKey = useMemo(() => {
    const ids = new Set<string>()
    for (const chat of chatTree.chats) {
      for (const worker of chat.running) {
        if (worker.worktreeId && worker.worktreeId !== sourceWorktreeId) {
          ids.add(worker.worktreeId)
        }
      }
    }
    return [...ids].sort().join('\n')
  }, [chatTree.chats, sourceWorktreeId])

  const extraWorktrees = useAppStateValue(
    useMemo(() => {
      const ids = chatTreeRunningWorktreeIdsKey ? chatTreeRunningWorktreeIdsKey.split('\n') : []
      let previous: Worktree[] = []
      return (state: AppState) => {
        if (ids.length === 0) {
          return previous.length === 0 ? previous : (previous = [])
        }
        const next = ids.flatMap((id) => {
          const wt = selectKnownWorktreeById(state, id)
          return wt ? [wt] : []
        })
        if (next.length === previous.length && next.every((wt, idx) => wt === previous[idx])) {
          return previous
        }
        previous = next
        return previous
      }
    }, [chatTreeRunningWorktreeIdsKey])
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

  const selectSiblingTargets = useMemo(() => {
    let inputs: unknown[] = []
    let previous: SiblingTargetRow[] = []
    return (state: AppState, statuses: RuntimeStatuses) => {
      const guardIds = selectSendApprovalGuardEnvironmentIds(statuses)
      const nextInputs: unknown[] = [guardIds, state.agentStatusEpoch]
      for (const sibling of siblingWorktrees) {
        nextInputs.push(
          state.tabsByWorktree[sibling.id],
          state.unifiedTabsByWorktree[sibling.id],
          selectLiveAgentStatusEntriesForWorktree(state, sibling.id),
          selectTerminalLayoutsForWorktree(state, sibling.id),
          selectLivePtyIdsForWorktree(state, sibling.id),
          selectRuntimePaneTitlesForWorktree(state, sibling.id)
        )
      }
      if (shallow(inputs, nextInputs)) {
        return previous
      }
      inputs = nextInputs
      const derived = deriveSiblingWorktreeSendTargets({
        state: {
          agentStatusByPaneKey: state.agentStatusByPaneKey,
          tabsByWorktree: state.tabsByWorktree,
          unifiedTabsByWorktree: state.unifiedTabsByWorktree,
          terminalLayoutsByTabId: state.terminalLayoutsByTabId,
          ptyIdsByTabId: state.ptyIdsByTabId,
          runtimePaneTitlesByTabId: state.runtimePaneTitlesByTabId,
          sendApprovalGuardEnvironmentIds: guardIds
        },
        siblingWorktrees,
        chatNames: getStructuredChatTabNames()
      })
      const next: SiblingTargetRow[] = derived.map((target) => {
        const entry = state.agentStatusByPaneKey.get(target.paneKey)
        const dotState: SiblingTargetRow['dotState'] =
          entry?.state === 'blocked'
            ? 'permission'
            : entry?.state === 'working'
              ? 'working'
              : entry?.state === 'waiting'
                ? 'waiting'
                : 'idle'
        return { target, dotState }
      })
      if (
        next.length !== previous.length ||
        next.some(
          (row, idx) =>
            row.dotState !== previous[idx]?.dotState || !shallow(row.target, previous[idx]?.target)
        )
      ) {
        previous = next
      }
      return previous
    }
  }, [siblingWorktrees])

  const siblingRows = useAppStateValueWithHostStatuses(selectSiblingTargets)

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
              key={`${target.targetWorktreeId}:${target.paneKey}`}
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
              <DropdownMenuSubContent className="min-w-[240px]">
                {overflowSiblings.map(({ target, dotState }) => (
                  <SiblingAgentTargetMenuItem
                    key={`${target.targetWorktreeId}:${target.paneKey}`}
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
    disabledReason ?? agentStateLabel(dotState)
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
