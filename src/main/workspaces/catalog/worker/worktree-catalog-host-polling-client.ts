import type {
  WorktreeBasePollEvent,
  WorktreeBaseSubscription,
  WorktreePollerWindowVisibility
} from '../../../ipc/worktrees/creation/worktree-base-directory-poller'
import type {
  GitCommonPollingOptions,
  GitCommonPollingSubscription
} from '../../../ipc/worktrees/git/worktree-git-common-polling'
import { onActiveGitStatusRefBindingChanged } from '../../../ipc/worktrees/git/worktree-git-status-ref-watch'
import type { WorktreeCatalogWorkerResponse } from './worktree-catalog-worker-protocol'
import {
  hasLiveWorktreeCatalogWorker,
  isWorktreeCatalogHostAvailable,
  onWorktreeCatalogResponse,
  onWorktreeCatalogWorkerExit,
  postToWorktreeCatalogWorker
} from './worktree-catalog-host-transport'

let nextSubId = 1

type ActiveGitCommonSub = {
  id: number
  commonDirPath: string
  pollIntervalMs: number
  includePrimary: boolean
  getStatusRefPaths: () => readonly string[]
  visibility: WorktreePollerWindowVisibility
  onEvents: (events: WorktreeBasePollEvent[]) => void
  onFullScan?: () => void
  onRootMissing?: (initial: boolean) => void
  options: GitCommonPollingOptions
  startedResolve?: () => void
}

type ActiveGitCommonPrimarySub = {
  id: number
  commonDirPath: string
  pollIntervalMs: number
  includePrimary: boolean
  getStatusRefPaths: () => readonly string[]
  visibility: WorktreePollerWindowVisibility
  onEvents: (events: WorktreeBasePollEvent[]) => void
  onFullScan?: () => void
  startedResolve?: () => void
}

const gitCommonSubs = new Map<number, ActiveGitCommonSub>()
const gitCommonPrimarySubs = new Map<number, ActiveGitCommonPrimarySub>()

function handlePollingResponse(response: WorktreeCatalogWorkerResponse): void {
  if (response.type === 'gitCommon:started') {
    const sub = gitCommonSubs.get(response.id)
    if (sub?.startedResolve) {
      const resolve = sub.startedResolve
      sub.startedResolve = undefined
      resolve()
    }
  } else if (response.type === 'gitCommon:events') {
    gitCommonSubs.get(response.id)?.onEvents(response.events)
  } else if (response.type === 'gitCommon:fullScan') {
    gitCommonSubs.get(response.id)?.onFullScan?.()
  } else if (response.type === 'gitCommon:rootMissing') {
    gitCommonSubs.get(response.id)?.onRootMissing?.(response.initial)
  } else if (response.type === 'gitCommonPrimary:started') {
    const sub = gitCommonPrimarySubs.get(response.id)
    if (sub?.startedResolve) {
      const resolve = sub.startedResolve
      sub.startedResolve = undefined
      resolve()
    }
  } else if (response.type === 'gitCommonPrimary:events') {
    gitCommonPrimarySubs.get(response.id)?.onEvents(response.events)
  } else if (response.type === 'gitCommonPrimary:fullScan') {
    gitCommonPrimarySubs.get(response.id)?.onFullScan?.()
  }
}

function sendGitCommonStart(sub: ActiveGitCommonSub): void {
  postToWorktreeCatalogWorker({
    type: 'gitCommon:start',
    id: sub.id,
    commonDirPath: sub.commonDirPath,
    pollIntervalMs: sub.pollIntervalMs,
    includePrimary: sub.includePrimary,
    statusRefPaths: [...sub.getStatusRefPaths()],
    visible: sub.visibility.isWindowVisible(),
    options: {
      ...(sub.options.reconciliationFullScanEveryTicks !== undefined
        ? { reconciliationFullScanEveryTicks: sub.options.reconciliationFullScanEveryTicks }
        : {}),
      ...(sub.options.minOnDemandScanIntervalMs !== undefined
        ? { minOnDemandScanIntervalMs: sub.options.minOnDemandScanIntervalMs }
        : {}),
      hasRootMissingCallback: Boolean(sub.onRootMissing)
    }
  })
}

function sendGitCommonPrimaryStart(sub: ActiveGitCommonPrimarySub): void {
  postToWorktreeCatalogWorker({
    type: 'gitCommonPrimary:start',
    id: sub.id,
    commonDirPath: sub.commonDirPath,
    pollIntervalMs: sub.pollIntervalMs,
    includePrimary: sub.includePrimary,
    statusRefPaths: [...sub.getStatusRefPaths()],
    visible: sub.visibility.isWindowVisible()
  })
}

onWorktreeCatalogResponse(handlePollingResponse)
onWorktreeCatalogWorkerExit(() => {
  for (const sub of gitCommonSubs.values()) {
    sub.startedResolve?.()
    sub.startedResolve = undefined
  }
  for (const sub of gitCommonPrimarySubs.values()) {
    sub.startedResolve?.()
    sub.startedResolve = undefined
  }
  if (
    !isWorktreeCatalogHostAvailable() ||
    (gitCommonSubs.size === 0 && gitCommonPrimarySubs.size === 0)
  ) {
    return
  }
  try {
    for (const sub of gitCommonSubs.values()) {
      sendGitCommonStart(sub)
    }
    for (const sub of gitCommonPrimarySubs.values()) {
      sendGitCommonPrimaryStart(sub)
    }
  } catch (error) {
    console.warn(
      '[worktree-catalog-host] failed to replay subscriptions:',
      error instanceof Error ? error.message : String(error)
    )
  }
})

export async function startHostedGitCommonPolling(
  commonDirPath: string,
  onEvents: (events: WorktreeBasePollEvent[]) => void,
  pollIntervalMs: number,
  visibility: WorktreePollerWindowVisibility,
  onFullScan?: () => void,
  includePrimary = true,
  getStatusRefPaths: () => readonly string[] = () => [],
  options: GitCommonPollingOptions = {}
): Promise<GitCommonPollingSubscription> {
  const id = nextSubId++
  let disposed = false
  const started = new Promise<void>((resolve) => {
    gitCommonSubs.set(id, {
      id,
      commonDirPath,
      pollIntervalMs,
      includePrimary,
      getStatusRefPaths,
      visibility,
      onEvents,
      onFullScan,
      onRootMissing: options.onRootMissing,
      options,
      startedResolve: resolve
    })
  })
  const unsubscribeVisible = visibility.onWindowBecameVisible(() => {
    if (!disposed) {
      postToWorktreeCatalogWorker({
        type: 'gitCommon:visibility',
        id,
        visible: true,
        becameVisible: true
      })
    }
  })
  const unsubscribeHidden = visibility.onWindowHidden?.(() => {
    if (!disposed) {
      postToWorktreeCatalogWorker({
        type: 'gitCommon:visibility',
        id,
        visible: false,
        hidden: true
      })
    }
  })
  const unsubscribeStatusRefs = onActiveGitStatusRefBindingChanged(() => {
    if (!disposed && hasLiveWorktreeCatalogWorker()) {
      postToWorktreeCatalogWorker({
        type: 'gitCommon:statusRefPaths',
        id,
        statusRefPaths: [...getStatusRefPaths()]
      })
    }
  })
  sendGitCommonStart(gitCommonSubs.get(id)!)
  await started
  let lastPokeSentAtMs = -Infinity
  const pokeThrottleMs = Math.min(1_000, options.minOnDemandScanIntervalMs ?? 1_000)
  return {
    poke: () => {
      if (disposed || !visibility.isWindowVisible()) {
        return false
      }
      const now = performance.now()
      if (now - lastPokeSentAtMs < pokeThrottleMs) {
        return false
      }
      lastPokeSentAtMs = now
      postToWorktreeCatalogWorker({ type: 'gitCommon:poke', id })
      return true
    },
    unsubscribe: async () => {
      if (disposed) {
        return
      }
      disposed = true
      unsubscribeVisible()
      unsubscribeHidden?.()
      unsubscribeStatusRefs()
      gitCommonSubs.delete(id)
      if (hasLiveWorktreeCatalogWorker()) {
        postToWorktreeCatalogWorker({ type: 'gitCommon:stop', id })
      }
    }
  }
}

export async function startHostedGitCommonPrimaryPolling(
  commonDirPath: string,
  getStatusRefPaths: () => readonly string[],
  onEvents: (events: WorktreeBasePollEvent[]) => void,
  pollIntervalMs: number,
  visibility: WorktreePollerWindowVisibility,
  onFullScan?: () => void,
  includePrimary = true
): Promise<WorktreeBaseSubscription> {
  const id = nextSubId++
  let disposed = false
  const started = new Promise<void>((resolve) => {
    gitCommonPrimarySubs.set(id, {
      id,
      commonDirPath,
      pollIntervalMs,
      includePrimary,
      getStatusRefPaths,
      visibility,
      onEvents,
      onFullScan,
      startedResolve: resolve
    })
  })
  const unsubscribeVisible = visibility.onWindowBecameVisible(() => {
    if (!disposed) {
      postToWorktreeCatalogWorker({
        type: 'gitCommonPrimary:visibility',
        id,
        visible: true,
        becameVisible: true
      })
    }
  })
  const unsubscribeHidden = visibility.onWindowHidden?.(() => {
    if (!disposed) {
      postToWorktreeCatalogWorker({ type: 'gitCommonPrimary:visibility', id, visible: false })
    }
  })
  const unsubscribeStatusRefs = onActiveGitStatusRefBindingChanged(() => {
    if (!disposed && hasLiveWorktreeCatalogWorker()) {
      postToWorktreeCatalogWorker({
        type: 'gitCommonPrimary:statusRefPaths',
        id,
        statusRefPaths: [...getStatusRefPaths()]
      })
    }
  })
  sendGitCommonPrimaryStart(gitCommonPrimarySubs.get(id)!)
  await started
  return {
    unsubscribe: async () => {
      if (disposed) {
        return
      }
      disposed = true
      unsubscribeVisible()
      unsubscribeHidden?.()
      unsubscribeStatusRefs()
      gitCommonPrimarySubs.delete(id)
      if (hasLiveWorktreeCatalogWorker()) {
        postToWorktreeCatalogWorker({ type: 'gitCommonPrimary:stop', id })
      }
    }
  }
}
