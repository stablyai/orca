import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { toast } from 'sonner'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { getFolderWorkspaceWorktree } from '#shared/folder-workspaces/folder-workspace-worktree'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { useAppStore } from '@/store'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { getActiveWebEnvironmentOrNull } from '@/web/runtime/client/web-active-environment-ref'
import { withWebBoardPairing } from '@/web/runtime/client/web-board-pairing-operations'
import {
  getWorkspaceStatus,
  makeWorkspaceStatusId
} from '../../../../../../shared/workspace/status/workspace-statuses'

import {
  ownerHostDefinesStatus,
  selectAllKnownWorkspaceStatuses,
  selectWorkspaceBoardStatuses
} from '@/store/workspaces/status/host-workspace-status-columns'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'

type WorkspaceStatuses = ReturnType<typeof useAppStore.getState>['workspaceStatuses']

const edits = new Map<BoardActions['setWorkspaceStatuses'], Promise<void>>()

type BoardActions = {
  setWorkspaceStatuses: ReturnType<typeof useAppStore.getState>['setWorkspaceStatuses']
  updateWorktreeMeta: ReturnType<typeof useAppStore.getState>['updateWorktreeMeta']
}

function editHost() {
  const web = getActiveWebEnvironmentOrNull()
  // Desktop columns belong to the local UI store regardless of which server has focus.
  return web ? `web:${web.id}:${web.pairingRevision ?? web.createdAt}` : 'local'
}

function runBoardEdit(
  host: string,
  action: BoardActions['setWorkspaceStatuses'],
  operation: () => Promise<void>
) {
  return host === 'local'
    ? runKeyedSerializedOperation(edits, action, operation)
    : withWebBoardPairing(operation)
}

function cardsInColumn(state: ReturnType<typeof useAppStore.getState>, id: string) {
  const board = selectWorkspaceBoardStatuses(state)
  const cards = getIndexedAllWorktrees(selectWorktreesByRepo(state)).filter(
    (row) => getWorkspaceStatus(row, board) === id
  )
  for (const folder of selectFolderWorkspaces(state)) {
    if (folder.workspaceStatus === id) {
      cards.push(getFolderWorkspaceWorktree(folder))
    }
  }
  return cards
}

function reportFailure(retry?: () => void) {
  toast.error(
    translate('sidebar.workspaceChangeNotSaved', "Couldn't save the change. Try again."),
    {
      action: retry ? { label: translate('common.retry', 'Retry'), onClick: retry } : undefined
    }
  )
}

async function moveRemovedCards(
  actions: BoardActions,
  cards: readonly Worktree[],
  statusId: string,
  index: number,
  host: ReturnType<typeof editHost>,
  previousTarget?: string
): Promise<void> {
  if (host !== editHost()) {
    return
  }
  const state = useAppStore.getState()
  const committed = state.committedWorkspaceStatuses
  const web = getActiveWebEnvironmentOrNull()
  const fallbackStatus = committed.some((column) => column.id === previousTarget)
    ? previousTarget
    : committed[Math.min(index, committed.length - 1)]?.id
  if (!fallbackStatus || committed.some((column) => column.id === statusId)) {
    return
  }
  const results = await Promise.allSettled(
    cards.map(async (worktree) => {
      // Web edits its paired host's own catalog. Its cached copy can still list the deleted column.
      const ownsCatalog =
        web &&
        (worktree.runtimeOwnerEnvironmentId
          ? worktree.runtimeOwnerEnvironmentId === web.id
          : worktree.hostId === toRuntimeExecutionHostId(web.id))
      if (!ownsCatalog && ownerHostDefinesStatus(state, worktree, statusId)) {
        return { ok: true }
      }
      return actions.updateWorktreeMeta(
        worktree.id,
        { workspaceStatus: fallbackStatus },
        {
          executionHostId: worktree.hostId ?? 'local',
          // A drag or checkout replacement during the save takes precedence.
          shouldApply: (current) =>
            host === editHost() &&
            !!current &&
            current.identity?.key === worktree.identity?.key &&
            current.instanceId === worktree.instanceId &&
            current.runtimeOwnerEnvironmentId === worktree.runtimeOwnerEnvironmentId &&
            current.workspaceStatus === worktree.workspaceStatus
        }
      )
    })
  )
  const failed = cards.filter((_, i) => {
    const result = results[i]
    return result.status === 'rejected' || !result.value.ok
  })
  if (failed.length) {
    reportFailure(() => {
      void runBoardEdit(host, actions.setWorkspaceStatuses, () =>
        moveRemovedCards(actions, failed, statusId, index, host, fallbackStatus)
      )
    })
  }
}

export function useWorkspaceKanbanStatusActions(args: BoardActions) {
  const t = useTranslate()

  // Each edit builds a full catalog. Replay it after the previous save or rollback.
  function edit(
    change: (current: WorkspaceStatuses) => WorkspaceStatuses | undefined,
    removedId?: string
  ) {
    const host = editHost()
    return runBoardEdit(host, args.setWorkspaceStatuses, async () => {
      const state = useAppStore.getState()
      if (editHost() !== host) {
        reportFailure()
        return
      }
      const current = state.workspaceStatuses
      const next = change(current)
      if (!next) {
        return
      }
      const cards = removedId === undefined ? [] : cardsInColumn(state, removedId)
      if (!(await args.setWorkspaceStatuses(next)) || editHost() !== host) {
        reportFailure()
        return
      }
      useAppStore.getState().recordFeatureInteraction('workspace-board-actions')
      if (removedId !== undefined) {
        await moveRemovedCards(
          args,
          cards,
          removedId,
          current.findIndex((status) => status.id === removedId),
          host
        )
      }
    })
  }

  function changeField(id: string, field: 'label' | 'color' | 'icon', value: string) {
    return edit((current) => {
      const target = current.find((status) => status.id === id)
      if (!target || !value || target[field] === value) {
        return
      }
      return current.map((status) => (status === target ? { ...status, [field]: value } : status))
    })
  }

  return {
    handleRenameStatus: (id: string, label: string) => changeField(id, 'label', label.trim()),
    handleChangeStatusColor: (id: string, color: string) => changeField(id, 'color', color),
    handleChangeStatusIcon: (id: string, icon: string) => changeField(id, 'icon', icon),
    handleMoveStatus: (id: string, direction: -1 | 1) =>
      edit((current) => {
        const index = current.findIndex((status) => status.id === id)
        const nextIndex = index + direction
        if (index === -1 || nextIndex < 0 || nextIndex >= current.length) {
          return
        }
        const next = [...current]
        const [moved] = next.splice(index, 1)
        next.splice(nextIndex, 0, moved)
        return next
      }),
    handleAddStatus: () =>
      edit((current) => [
        ...current,
        {
          id: makeWorkspaceStatusId(
            `status-${createNonSecureContextUuid()}`,
            selectAllKnownWorkspaceStatuses(useAppStore.getState())
          ),
          label: t(
            'auto.components.sidebar.workspaceKanbanStatus.defaultLabel',
            'Status {{number}}',
            { number: current.length + 1 }
          )
        }
      ]),
    handleRemoveStatus: (id: string) =>
      edit((current) => {
        if (current.length <= 1 || !current.some((status) => status.id === id)) {
          return
        }
        return current.filter((status) => status.id !== id)
      }, id)
  }
}
