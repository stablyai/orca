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
import {
  getActiveWebEnvironmentOrNull,
  workspaceStatusHostKey as editHost
} from '@/web/runtime/client/web-active-environment-ref'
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
      ...(retry ? { duration: Infinity } : {}),
      action: retry ? { label: translate('common.retry', 'Retry'), onClick: retry } : undefined
    }
  )
}

async function reconcileRemoval(
  actions: BoardActions,
  cards: readonly Worktree[],
  statusId: string,
  index: number,
  host: string,
  retryRemoval = false
): Promise<void> {
  if (host !== editHost()) {
    reportFailure()
    return
  }
  const refreshed = await useAppStore.getState().refreshWorkspaceStatuses()
  if (host !== editHost()) {
    reportFailure()
    return
  }
  const state = useAppStore.getState()
  const current = state.committedWorkspaceStatuses
  const position = current.findIndex((status) => status.id === statusId)
  if (refreshed && position === -1) {
    await moveRemovedCards(actions, cards, statusId, index, host)
    return
  }
  // Only an explicit retry may repeat a deletion, using the catalog as it stands now.
  if (refreshed && current.length <= 1) {
    reportFailure()
    return
  }
  if (refreshed && retryRemoval) {
    const remaining = current.filter((status) => status.id !== statusId)
    const latestCards = cardsInColumn(state, statusId)
    return (await actions.setWorkspaceStatuses(remaining))
      ? moveRemovedCards(actions, latestCards, statusId, position, host)
      : reconcileRemoval(actions, latestCards, statusId, position, host)
  }
  reportFailure(() => {
    void runBoardEdit(host, actions.setWorkspaceStatuses, () =>
      reconcileRemoval(actions, cards, statusId, index, host, true)
    )
  })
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
            current.createdAt === worktree.createdAt &&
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
      const index = current.findIndex((status) => status.id === removedId)
      if (!(await args.setWorkspaceStatuses(next)) || editHost() !== host) {
        if (removedId !== undefined && cards.length && host === editHost()) {
          await reconcileRemoval(args, cards, removedId, index, host)
          return
        }
        reportFailure()
        return
      }
      useAppStore.getState().recordFeatureInteraction('workspace-board-actions')
      if (removedId !== undefined) {
        await moveRemovedCards(args, cards, removedId, index, host)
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
