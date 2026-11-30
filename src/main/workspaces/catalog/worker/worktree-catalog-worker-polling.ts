import type { WorktreePollerWindowVisibility } from '../../../ipc/worktrees/creation/worktree-base-directory-poller'
import {
  startGitCommonPollingInProcess,
  type GitCommonPollingSubscription
} from '../../../ipc/worktrees/git/worktree-git-common-polling'
import { startGitCommonPrimaryPollingInProcess } from '../../../ipc/worktrees/git/worktree-git-common-primary-polling'
import type {
  WorktreeCatalogWorkerRequest,
  WorktreeCatalogWorkerResponse
} from './worktree-catalog-worker-protocol'
import { handleWorktreeCatalogFolderUpgradeRequest } from './worktree-catalog-worker-folder-upgrade'

type SendFn = (message: WorktreeCatalogWorkerResponse) => void

type WorkerVisibilityController = {
  visibility: WorktreePollerWindowVisibility
  update: (visible: boolean, becameVisible?: boolean, hidden?: boolean) => void
}

function createWorkerVisibility(initialVisible: boolean): WorkerVisibilityController {
  let visible = initialVisible
  const becameVisibleListeners = new Set<() => void>()
  const hiddenListeners = new Set<() => void>()
  return {
    visibility: {
      isWindowVisible: () => visible,
      onWindowBecameVisible: (listener) => {
        becameVisibleListeners.add(listener)
        return () => {
          becameVisibleListeners.delete(listener)
        }
      },
      onWindowHidden: (listener) => {
        hiddenListeners.add(listener)
        return () => {
          hiddenListeners.delete(listener)
        }
      }
    },
    update: (nextVisible, becameVisible, hidden) => {
      visible = nextVisible
      if (hidden) {
        for (const listener of hiddenListeners) {
          listener()
        }
      }
      if (becameVisible) {
        for (const listener of becameVisibleListeners) {
          listener()
        }
      }
    }
  }
}

type GitCommonEntry = {
  subscription: GitCommonPollingSubscription | null
  pendingStop: boolean
  visibility: WorkerVisibilityController
  statusRefPaths: string[]
}

type GitCommonPrimaryEntry = {
  unsubscribe: (() => Promise<void>) | null
  pendingStop: boolean
  visibility: WorkerVisibilityController
  statusRefPaths: string[]
}

const gitCommonEntries = new Map<number, GitCommonEntry>()
const gitCommonPrimaryEntries = new Map<number, GitCommonPrimaryEntry>()

export function handleWorktreeCatalogPollingRequest(
  request: WorktreeCatalogWorkerRequest,
  send: SendFn
): boolean {
  if (handleWorktreeCatalogFolderUpgradeRequest(request, send)) {
    return true
  }
  switch (request.type) {
    case 'gitCommon:start': {
      const visibility = createWorkerVisibility(request.visible)
      const entry: GitCommonEntry = {
        subscription: null,
        pendingStop: false,
        visibility,
        statusRefPaths: request.statusRefPaths
      }
      gitCommonEntries.set(request.id, entry)
      void startGitCommonPollingInProcess(
        request.commonDirPath,
        (events) => send({ type: 'gitCommon:events', id: request.id, events }),
        request.pollIntervalMs,
        visibility.visibility,
        () => send({ type: 'gitCommon:fullScan', id: request.id }),
        request.includePrimary,
        () => entry.statusRefPaths,
        {
          ...(request.options.reconciliationFullScanEveryTicks !== undefined
            ? { reconciliationFullScanEveryTicks: request.options.reconciliationFullScanEveryTicks }
            : {}),
          ...(request.options.minOnDemandScanIntervalMs !== undefined
            ? { minOnDemandScanIntervalMs: request.options.minOnDemandScanIntervalMs }
            : {}),
          ...(request.options.hasRootMissingCallback
            ? {
                onRootMissing: (initial) =>
                  send({ type: 'gitCommon:rootMissing', id: request.id, initial })
              }
            : {})
        }
      )
        .then((subscription) => {
          if (entry.pendingStop) {
            gitCommonEntries.delete(request.id)
            void subscription.unsubscribe()
            return
          }
          entry.subscription = subscription
          send({ type: 'gitCommon:started', id: request.id })
        })
        .catch(() => {
          gitCommonEntries.delete(request.id)
          send({ type: 'gitCommon:started', id: request.id })
        })
      return true
    }
    case 'gitCommon:poke':
      gitCommonEntries.get(request.id)?.subscription?.poke()
      return true
    case 'gitCommon:visibility':
      gitCommonEntries
        .get(request.id)
        ?.visibility.update(request.visible, request.becameVisible, request.hidden)
      return true
    case 'gitCommon:statusRefPaths': {
      const entry = gitCommonEntries.get(request.id)
      if (entry) {
        entry.statusRefPaths = request.statusRefPaths
      }
      return true
    }
    case 'gitCommon:stop': {
      const entry = gitCommonEntries.get(request.id)
      if (entry) {
        entry.pendingStop = true
        if (entry.subscription) {
          gitCommonEntries.delete(request.id)
          void entry.subscription.unsubscribe()
        }
      }
      return true
    }
    case 'gitCommonPrimary:start': {
      const visibility = createWorkerVisibility(request.visible)
      const entry: GitCommonPrimaryEntry = {
        unsubscribe: null,
        pendingStop: false,
        visibility,
        statusRefPaths: request.statusRefPaths
      }
      gitCommonPrimaryEntries.set(request.id, entry)
      void startGitCommonPrimaryPollingInProcess(
        request.commonDirPath,
        () => entry.statusRefPaths,
        (events) => send({ type: 'gitCommonPrimary:events', id: request.id, events }),
        request.pollIntervalMs,
        visibility.visibility,
        () => send({ type: 'gitCommonPrimary:fullScan', id: request.id }),
        request.includePrimary
      )
        .then((subscription) => {
          if (entry.pendingStop) {
            gitCommonPrimaryEntries.delete(request.id)
            void subscription.unsubscribe()
            return
          }
          entry.unsubscribe = subscription.unsubscribe
          send({ type: 'gitCommonPrimary:started', id: request.id })
        })
        .catch(() => {
          gitCommonPrimaryEntries.delete(request.id)
          send({ type: 'gitCommonPrimary:started', id: request.id })
        })
      return true
    }
    case 'gitCommonPrimary:visibility':
      gitCommonPrimaryEntries
        .get(request.id)
        ?.visibility.update(request.visible, request.becameVisible)
      return true
    case 'gitCommonPrimary:statusRefPaths': {
      const entry = gitCommonPrimaryEntries.get(request.id)
      if (entry) {
        entry.statusRefPaths = request.statusRefPaths
      }
      return true
    }
    case 'gitCommonPrimary:stop': {
      const entry = gitCommonPrimaryEntries.get(request.id)
      if (entry) {
        entry.pendingStop = true
        if (entry.unsubscribe) {
          gitCommonPrimaryEntries.delete(request.id)
          void entry.unsubscribe()
        }
      }
      return true
    }
    default:
      return false
  }
}
