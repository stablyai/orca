import type { AppState } from '@/store/types'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { useAppStore } from '../../../store/index'

const SEAM_CREATE_SELECTION_FIELDS = [
  'activeWorktreeId',
  'activeGroupIdByWorktree',
  'groupsByWorktree'
] as const

type Deferred = { promise: Promise<void>; resolve: () => void }

type EmptyGroupCreateBatch = {
  readonly worktreeId: string
  groupId: string
  readonly tabIds: Set<string>
  readonly pendingIds: Map<number, Deferred>
  autoSelectedTabId: string | null
  repairedKey: string | null
  repairDepth: number
  userNavigated: boolean
  unsubscribe: () => void
}

export type TerminalCreateSelection = {
  readonly isCurrent?: () => boolean
  readonly key: string
  readonly token: number
  readonly worktreeId: string
  readonly emptyGroupBatch?: EmptyGroupCreateBatch
}

const EARLIER_BATCH_WAIT_TIMEOUT_MS = 16_000
const latestTokenByWorktree = new Map<string, number>()
const emptyGroupBatchByWorktree = new Map<string, EmptyGroupCreateBatch>()
const waitersByWorktree = new Map<string, Set<() => void>>()
let nextCreateSelectionToken = 0

function createDeferred(): Deferred {
  let resolve!: () => void
  const promise = new Promise<void>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function notifySelectionChanged(worktreeId: string): void {
  const waiters = waitersByWorktree.get(worktreeId)
  if (waiters) {
    for (const wake of waiters) {
      wake()
    }
  }
}

function selectionParts(
  state: Pick<AppState, 'activeWorktreeId' | 'activeGroupIdByWorktree' | 'groupsByWorktree'>,
  worktreeId: string
) {
  const groups = state.groupsByWorktree[worktreeId] ?? []
  const groupId = state.activeGroupIdByWorktree[worktreeId] ?? groups[0]?.id ?? ''
  const tabId = groups.find((group) => group.id === groupId)?.activeTabId ?? ''
  return { groupId, tabId, key: `${state.activeWorktreeId ?? ''}|${groupId}|${tabId}` }
}

function observeBatchSelection(batch: EmptyGroupCreateBatch, state: AppState): void {
  if (batch.userNavigated || batch.repairDepth > 0) {
    return
  }
  const { key } = selectionParts(state, batch.worktreeId)
  const prefix = `${batch.worktreeId}|${batch.groupId}|`
  if (!key.startsWith(prefix)) {
    batch.userNavigated = true
    notifySelectionChanged(batch.worktreeId)
    return
  }
  const selectedTabId = key.slice(prefix.length)
  if (!selectedTabId) {
    if (batch.autoSelectedTabId !== null) {
      batch.autoSelectedTabId = null
      notifySelectionChanged(batch.worktreeId)
    }
    return
  }
  if (batch.autoSelectedTabId === null) {
    batch.autoSelectedTabId = selectedTabId
    notifySelectionChanged(batch.worktreeId)
    return
  }
  if (selectedTabId !== batch.autoSelectedTabId) {
    const group = (state.groupsByWorktree[batch.worktreeId] ?? []).find(
      (candidate) => candidate.id === batch.groupId
    )
    if (group && !group.tabOrder.includes(batch.autoSelectedTabId)) {
      batch.autoSelectedTabId = selectedTabId
    } else {
      batch.userNavigated = true
    }
    notifySelectionChanged(batch.worktreeId)
  }
}

function disposeEmptyGroupBatch(batch: EmptyGroupCreateBatch): void {
  batch.unsubscribe()
  batch.unsubscribe = () => {}
  if (emptyGroupBatchByWorktree.get(batch.worktreeId) === batch) {
    emptyGroupBatchByWorktree.delete(batch.worktreeId)
  }
}

export function captureTerminalCreateSelection(worktreeId: string): TerminalCreateSelection {
  const { groupId, tabId, key } = selectionParts(useAppStore.getState(), worktreeId)
  const token = ++nextCreateSelectionToken
  latestTokenByWorktree.set(worktreeId, token)
  notifySelectionChanged(worktreeId)
  const existing = emptyGroupBatchByWorktree.get(worktreeId)
  if (!groupId || tabId) {
    if (existing) {
      disposeEmptyGroupBatch(existing)
    }
    return { key, token, worktreeId }
  }
  let batch = existing?.groupId === groupId && !existing.userNavigated ? existing : null
  if (!batch) {
    if (existing) {
      disposeEmptyGroupBatch(existing)
    }
    const created: EmptyGroupCreateBatch = {
      worktreeId,
      groupId,
      tabIds: new Set<string>(),
      pendingIds: new Map(),
      autoSelectedTabId: null,
      repairedKey: null,
      repairDepth: 0,
      userNavigated: false,
      unsubscribe: () => {}
    }
    if (typeof useAppStore.subscribeKeys === 'function') {
      created.unsubscribe = subscribeAppStoreKeys(SEAM_CREATE_SELECTION_FIELDS, () => {
        observeBatchSelection(created, useAppStore.getState())
      })
    }
    emptyGroupBatchByWorktree.set(worktreeId, created)
    batch = created
  }
  batch.pendingIds.set(token, createDeferred())
  return { key, token, worktreeId, emptyGroupBatch: batch }
}

export function resolveTerminalCreateBatchToken(
  selection: TerminalCreateSelection | undefined,
  unifiedTabId?: string
): void {
  const batch = selection?.emptyGroupBatch
  if (!selection || !batch) {
    return
  }
  if (unifiedTabId) {
    batch.tabIds.add(unifiedTabId)
  }
  const entry = batch.pendingIds.get(selection.token)
  if (entry) {
    batch.pendingIds.delete(selection.token)
    entry.resolve()
  }
}

export function releaseTerminalCreateSelection(
  selection: TerminalCreateSelection | undefined
): void {
  if (!selection) {
    return
  }
  resolveTerminalCreateBatchToken(selection)
  if (latestTokenByWorktree.get(selection.worktreeId) === selection.token) {
    latestTokenByWorktree.delete(selection.worktreeId)
    if (selection.emptyGroupBatch) {
      disposeEmptyGroupBatch(selection.emptyGroupBatch)
    }
    notifySelectionChanged(selection.worktreeId)
  }
}

export function runWithBatchPlacementRepair(
  selection: TerminalCreateSelection | undefined,
  repair: () => void
): void {
  const batch = selection?.emptyGroupBatch
  if (!batch) {
    repair()
    return
  }
  batch.repairDepth += 1
  try {
    repair()
  } finally {
    batch.repairDepth -= 1
    if (batch.repairDepth === 0 && !batch.userNavigated) {
      const post = useAppStore.getState()
      const groups = post.groupsByWorktree[batch.worktreeId] ?? []
      if (
        post.activeWorktreeId === batch.worktreeId &&
        !groups.some((g) => g.id === batch.groupId)
      ) {
        const next = selectionParts(post, batch.worktreeId)
        batch.groupId = next.groupId
        batch.autoSelectedTabId = next.tabId || null
        batch.repairedKey = next.key
        notifySelectionChanged(batch.worktreeId)
      } else {
        observeBatchSelection(batch, post)
      }
    }
  }
}

/** Wait until the first auto-selected tab is identified, selection is invalidated, or earlier batch RPCs finish. */
export async function waitForEarlierEmptyGroupBatchIds(
  worktreeId: string,
  unifiedTabId: string,
  selection: TerminalCreateSelection,
  timeoutMs = EARLIER_BATCH_WAIT_TIMEOUT_MS
): Promise<boolean> {
  const batch = selection.emptyGroupBatch
  if (!batch) {
    return true
  }
  observeBatchSelection(batch, useAppStore.getState())
  const needsWait = (): boolean => {
    if (batch.userNavigated || latestTokenByWorktree.get(worktreeId) !== selection.token) {
      return false
    }
    const auto = batch.autoSelectedTabId
    return !(
      !auto ||
      auto === unifiedTabId ||
      batch.tabIds.has(auto) ||
      (batch.repairedKey !== null &&
        selectionParts(useAppStore.getState(), worktreeId).key === batch.repairedKey)
    )
  }
  const deadline = Date.now() + timeoutMs
  while (needsWait()) {
    const remainingMs = deadline - Date.now()
    if (remainingMs <= 0) {
      return false
    }
    const earlier = [...batch.pendingIds]
      .filter(([token]) => token < selection.token)
      .map(([, entry]) => entry.promise)
    if (earlier.length === 0) {
      return !batch.userNavigated
    }
    const invalidated = createDeferred()
    const waiters = waitersByWorktree.get(worktreeId) ?? new Set<() => void>()
    waiters.add(invalidated.resolve)
    waitersByWorktree.set(worktreeId, waiters)
    const timer = setTimeout(invalidated.resolve, remainingMs)
    try {
      if (needsWait()) {
        await Promise.race([...earlier, invalidated.promise])
      }
    } finally {
      clearTimeout(timer)
      waiters.delete(invalidated.resolve)
      if (waiters.size === 0) {
        waitersByWorktree.delete(worktreeId)
      }
    }
  }
  return !batch.userNavigated
}

export function shouldActivateFrameDrawnCreatedTab(
  worktreeId: string,
  unifiedTabId: string,
  selection: TerminalCreateSelection,
  state: AppState
): boolean {
  const batch = selection.emptyGroupBatch
  if (batch) {
    observeBatchSelection(batch, state)
  }
  resolveTerminalCreateBatchToken(selection, unifiedTabId)
  if (latestTokenByWorktree.get(worktreeId) !== selection.token) {
    return false
  }
  latestTokenByWorktree.delete(worktreeId)
  if (batch) {
    disposeEmptyGroupBatch(batch)
  }
  if (selection.isCurrent?.() === false || state.activeWorktreeId !== worktreeId) {
    return false
  }
  const { key: currentKey } = selectionParts(state, worktreeId)
  if (
    currentKey === selection.key ||
    (batch &&
      !batch.userNavigated &&
      batch.repairedKey !== null &&
      currentKey === batch.repairedKey)
  ) {
    return true
  }
  if (batch && !batch.userNavigated) {
    const prefix = `${worktreeId}|${batch.groupId}|`
    if (currentKey.startsWith(prefix)) {
      const selectedTabId = currentKey.slice(prefix.length)
      return (
        selectedTabId === unifiedTabId ||
        (selectedTabId === batch.autoSelectedTabId && batch.tabIds.has(selectedTabId))
      )
    }
  }
  return false
}
