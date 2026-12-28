import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { toast } from 'sonner'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { getFolderWorkspaceWorktree } from '#shared/folder-workspaces/folder-workspace-worktree'
import { resolveQualifiedFolderWorkspaceResult } from '#shared/folder-workspaces/folder-workspace-execution-host'
import { folderGroupIndex } from '@/store/workspaces/catalog/folder-workspace-record-index'
import { useEffect } from 'react'
import { subscribeAppStoreKeys, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  finishRemoval,
  pendingRemovals,
  prepareRemoval,
  removalScope,
  saveRemoval,
  withRemovalLock,
  type PendingRemoval
} from './workspace-status-removal'
import { useAppStore } from '@/store'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { workspaceStatusHostKey as editHost } from '@/web/runtime/client/web-active-environment-ref'
import { withWebBoardPairing } from '@/web/runtime/client/web-board-pairing-operations'
import {
  getWorkspaceStatus,
  makeWorkspaceStatusId
} from '../../../../../../shared/workspace/status/workspace-statuses'

import {
  selectAllKnownWorkspaceStatuses,
  selectWorkspaceBoardStatuses
} from '@/store/workspaces/status/host-workspace-status-columns'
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
      const result = resolveQualifiedFolderWorkspaceResult(
        { folderWorkspaces: [folder], repos: state.repos, projectGroups: state.projectGroups },
        folder.id,
        undefined,
        folderGroupIndex(state.projectGroups)
      )
      if (result.kind !== 'selected') {
        throw new Error('Cannot identify the folder workspace owner')
      }
      cards.push(getFolderWorkspaceWorktree(folder, result.value))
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
  removal: PendingRemoval,
  refresh: boolean,
  retryDelete?: () => void
): Promise<void> {
  const result = await finishRemoval(removal, actions.updateWorktreeMeta, refresh).catch(
    () => 'retry'
  )
  if (result === 'present') {
    if (retryDelete) {
      reportFailure(retryDelete)
    }
    return
  }
  if (result === 'retry') {
    reportFailure(() => {
      if (removal.key.startsWith(removalScope())) {
        void runBoardEdit(editHost(), actions.setWorkspaceStatuses, () =>
          withRemovalLock(removal, () => reconcileRemoval(actions, removal, true, retryDelete))
        )
      }
    })
  }
}

function removeStatus(
  actions: BoardActions,
  id: string,
  scope: string,
  refresh = false
): Promise<void> {
  return runBoardEdit(editHost(), actions.setWorkspaceStatuses, async () => {
    if (
      scope !== removalScope() ||
      (refresh && !(await useAppStore.getState().refreshWorkspaceStatuses()))
    ) {
      reportFailure(() => void removeStatus(actions, id, scope, true))
      return
    }
    const state = useAppStore.getState()
    const current = state.workspaceStatuses
    const index = current.findIndex((column) => column.id === id)
    if (scope !== removalScope() || current.length <= 1 || index === -1) {
      return
    }
    const next = current.filter((column) => column.id !== id)
    const removal = await prepareRemoval(
      scope,
      id,
      index,
      next[Math.min(index, next.length - 1)].id,
      cardsInColumn(state, id)
    )
    if (!removal) {
      toast.error(
        translate(
          'agentLaunch.updateServer',
          'Update Orca on this workspace’s server, then try again.'
        )
      )
      return
    }
    await withRemovalLock(removal, async () => {
      if (scope !== removalScope() || useAppStore.getState().workspaceStatuses !== current) {
        reportFailure()
        return
      }
      saveRemoval(removal)
      const saved = await actions.setWorkspaceStatuses(next)
      if (saved && scope === removalScope()) {
        useAppStore.getState().recordFeatureInteraction('workspace-board-actions')
      }
      await reconcileRemoval(
        actions,
        removal,
        !saved,
        () => void removeStatus(actions, id, scope, true)
      )
    })
  }).catch(() => reportFailure(() => void removeStatus(actions, id, scope, true)))
}

export function useWorkspaceKanbanStatusActions(args: BoardActions & { open: boolean }) {
  const t = useTranslate()
  const ready = useAppStoreKey('persistedUIReady')
  const profile = useAppStoreKey('activeOrcaProfileId')
  const { open, setWorkspaceStatuses, updateWorktreeMeta } = args

  useEffect(() => {
    if (!open || !ready) {
      return
    }
    const scope = removalScope()
    const waiting = new Set<string>()
    const columnPresent = (id: string) =>
      useAppStore.getState().committedWorkspaceStatuses.some((column) => column.id === id)
    const recover = () =>
      void runBoardEdit(editHost(), setWorkspaceStatuses, async () => {
        if (scope !== removalScope()) {
          return
        }
        for (const removal of pendingRemovals(scope)) {
          // A column save can land while recovery is still reading the previous catalog.
          if (columnPresent(removal.statusId)) {
            waiting.add(removal.statusId)
          }
          await withRemovalLock(removal, () =>
            reconcileRemoval({ setWorkspaceStatuses, updateWorktreeMeta }, removal, true)
          )
          if (localStorage.getItem(removal.key) && columnPresent(removal.statusId)) {
            waiting.add(removal.statusId)
          } else {
            waiting.delete(removal.statusId)
          }
        }
      }).catch(() => reportFailure())
    recover()
    return subscribeAppStoreKeys(['committedWorkspaceStatuses'], () => {
      for (const id of waiting) {
        if (!columnPresent(id)) {
          waiting.delete(id)
          recover()
          break
        }
      }
    })
  }, [open, ready, profile, setWorkspaceStatuses, updateWorktreeMeta])

  // Each edit builds a full catalog. Replay it after the previous save or rollback.
  function edit(change: (current: WorkspaceStatuses) => WorkspaceStatuses | undefined) {
    const scope = removalScope()
    return runBoardEdit(editHost(), args.setWorkspaceStatuses, async () => {
      if (scope !== removalScope()) {
        reportFailure()
        return
      }
      const next = change(useAppStore.getState().workspaceStatuses)
      if (!next) {
        return
      }
      if (!(await args.setWorkspaceStatuses(next)) || scope !== removalScope()) {
        reportFailure()
        return
      }
      useAppStore.getState().recordFeatureInteraction('workspace-board-actions')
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
    handleRemoveStatus: (id: string) => removeStatus(args, id, removalScope())
  }
}
