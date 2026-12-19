import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useEffect, useState } from 'react'
import { ArrowRightLeft } from 'lucide-react'
import {
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { MenuItemBlockedReason } from '@/components/ui/menu-item-blocked-reason'
import { useBoundedHostRows } from '@/components/host-picker/use-bounded-host-rows'
import { HostListSearchField } from '@/components/host-picker/HostListSearchField'
import { HostListOverflowNote } from '@/components/host-picker/HostListOverflowNote'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { getRuntimeTargetForWorktreeOwner } from '@/lib/files/access/file-owner-runtime-target'
import { useWorktreeAgentRows } from '../../workspace-card/activity/useWorktreeAgentRows'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import { fleetTrustChoice } from '../../../../../../shared/orchestration/fleet-dashboard/fleet-dashboard-text'
import { workerMoveTargetDetail } from '../../../../../../shared/orchestration/fleet-dashboard/worker-move-targets'
import type { WorkerDockMoveTarget } from '../../../native-chat/tools/tasks/dock/worker-dock-move'
import {
  chatMoveTargetName,
  chatMoveTargetRefusal,
  loadChatMoveTargets
} from '../../../native-chat/pane/move/chat-move-actions'
import {
  agentRowMovableChat,
  workspaceMovableChats,
  type WorkspaceMovableChat
} from './workspace-movable-chats'

const NO_TABS: readonly Tab[] = []

/** A confirmed pick: one chat, or the whole workspace; the computer it is on (null: this one) and where it goes. */
export type WorktreeHostMoveRequest = {
  worktreeId: string
  /** The agent row's chat; null moves the whole workspace with all its chats and terminals. */
  chat: WorkspaceMovableChat | null
  /** The workspace's chats, for what the confirmation says moves. */
  chats: readonly WorkspaceMovableChat[]
  isFolder: boolean
  from: string | null
  target: WorkerDockMoveTarget
}

/**
 * "Move to computer…" on a workspace or one of its agent rows: the paired computers that can take
 * the workspace (or the row's chat), each with its trust and free RAM like Fleet's "Move to…".
 * Hidden while the worker fleet is off or no other computer is paired; a pick asks for
 * confirmation before anything moves.
 */
export function WorktreeMoveToHostMenuItem({
  worktreeId,
  folderWorkspaceId,
  agentPaneKey,
  disabled,
  onPick
}: {
  worktreeId: string
  folderWorkspaceId: string | null
  /** The agent row the menu opened from; null for the workspace itself. */
  agentPaneKey: string | null
  disabled: boolean
  onPick: (request: WorktreeHostMoveRequest) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const fleetOn = useAppStoreFields(
    ['settings'],
    (s) => s.settings?.experimentalWorkerFleet === true
  )
  const from = useAppStore((s) => {
    const owner = getRuntimeTargetForWorktreeOwner(s, worktreeId)
    return owner?.kind === 'environment' ? owner.environmentId : null
  })
  const tabs = useAppStoreFields(
    ['unifiedTabsByWorktree'],
    (s) => s.unifiedTabsByWorktree[worktreeId] ?? NO_TABS
  )
  const rows = useWorktreeAgentRows(worktreeId, fleetOn)
  const [targets, setTargets] = useState<WorkerDockMoveTarget[] | null>(null)
  useEffect(() => {
    if (!fleetOn) {
      return
    }
    let live = true
    void loadChatMoveTargets(from).then((loaded) => {
      if (live) {
        setTargets(loaded)
      }
    })
    return () => {
      live = false
    }
  }, [fleetOn, from])
  if (!fleetOn || !targets || targets.length === 0) {
    return null
  }
  const isFolder = folderWorkspaceId !== null
  const chats = workspaceMovableChats(worktreeId, rows, tabs)
  const chat = agentPaneKey ? agentRowMovableChat(chats, agentPaneKey) : null
  const label = t('components.sidebar.hostMove.moveToComputer', 'Move to computer…')
  const reason = blockedReason({ t, isFolder, agentPaneKey, chat, chatCount: chats.length })
  const moveId = folderWorkspaceId ? `folder:${folderWorkspaceId}` : worktreeId
  return (
    <MenuItemBlockedReason
      reason={reason}
      label={label}
      side="right"
      render={(props) => (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger {...props} disabled={disabled || props.disabled}>
            <ArrowRightLeft className="size-3.5" />
            {label}
          </DropdownMenuSubTrigger>
          {!props.disabled ? (
            <DropdownMenuSubContent>
              <HostRows
                targets={targets}
                onPick={(target) =>
                  onPick({ worktreeId: moveId, chat, chats, isFolder, from, target })
                }
              />
            </DropdownMenuSubContent>
          ) : null}
        </DropdownMenuSub>
      )}
    />
  )
}

function blockedReason(args: {
  t: ReturnType<typeof useTranslate>
  isFolder: boolean
  agentPaneKey: string | null
  chat: WorkspaceMovableChat | null
  chatCount: number
}): string | null {
  const { t, isFolder, agentPaneKey, chat, chatCount } = args
  if (agentPaneKey) {
    return chat
      ? null
      : t(
          'components.sidebar.hostMove.agentNotMovable',
          'Only a Claude or Codex agent with a conversation moves to another computer'
        )
  }
  return isFolder && chatCount > 0
    ? t(
        'components.sidebar.hostMove.folderChats',
        "Chats move only with git workspaces: close this folder's chats first"
      )
    : null
}

function HostRows({
  targets,
  onPick
}: {
  targets: readonly WorkerDockMoveTarget[]
  onPick: (target: WorkerDockMoveTarget) => void
}): React.JSX.Element {
  const t = useTranslate()
  const rows = useBoundedHostRows(
    targets.map((target) => ({ id: target.id, label: chatMoveTargetName(target, t), target }))
  )
  return (
    <>
      {rows.searchable ? (
        <HostListSearchField value={rows.query} onChange={rows.setQuery} inMenu />
      ) : null}
      {rows.shown.map((row) => {
        const refusal = chatMoveTargetRefusal(row.target, t)
        const detail = workerMoveTargetDetail(
          t,
          row.target,
          (tier) => fleetTrustChoice(t, tier).label
        )
        return (
          <MenuItemBlockedReason
            key={row.id}
            reason={refusal}
            label={row.label}
            side="right"
            render={(props) => (
              <DropdownMenuItem {...props} onSelect={() => onPick(row.target)}>
                <span className="truncate">{row.label}</span>
                {detail ? (
                  <span className="ml-auto pl-3 text-xs text-muted-foreground">{detail}</span>
                ) : null}
              </DropdownMenuItem>
            )}
          />
        )
      })}
      <HostListOverflowNote hiddenCount={rows.hiddenCount} />
    </>
  )
}
