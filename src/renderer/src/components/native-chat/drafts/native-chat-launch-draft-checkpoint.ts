import type { NativeChatComposerDraftJournalSnapshot } from './native-chat-composer-draft-journal'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import type {
  NativeChatComposerDraftOwner as Owner,
  StoredNativeChatComposerDraft as Draft
} from './native-chat-composer-draft-storage'
import {
  parseLaunchMoveTarget,
  pendingCreationId,
  structuredAgentSessionIdOfDraftScope,
  type LaunchMoveTarget
} from './native-chat-draft-scope'

const prefix = 'orca:launchDraftMove:v1:'
const targets = new Map<string, LaunchMoveTarget>()
const local = new Map<string, () => void>()
const retiring = new Set<string>()
const lockKey = (scope: string) => `orca:${scope}`
const locks = () => (typeof navigator === 'undefined' ? undefined : navigator.locks)

export function holdPendingCreationDraft(scope: string): void {
  if (!pendingCreationId(scope)) {
    return
  }
  forgetLaunchDraftOffer(scope)
  retiring.delete(scope)
  if (local.has(scope)) {
    return
  }
  const held = Promise.withResolvers<void>()
  local.set(scope, held.resolve)
  void locks()
    ?.request(lockKey(scope), () => held.promise)
    .catch(() => {})
}

export function retirePendingCreationDraft(scope: string, pending: boolean): void {
  if (!pendingCreationId(scope)) {
    return
  }
  if (pending) {
    retiring.add(scope)
  } else {
    releasePendingCreationDraft(scope)
  }
}

// A user can erase all input and type again while worktree creation is still running.
export function confirmLaunchDraftRemoval(scope: string): void {
  if (retiring.has(scope) || !local.has(scope)) {
    releasePendingCreationDraft(scope)
  }
}

export function releasePendingCreationDraft(scope: string): void {
  if (!pendingCreationId(scope)) {
    return
  }
  retiring.delete(scope)
  local.get(scope)?.()
  local.delete(scope)
  setLaunchMoveTarget(scope)
}

/** A live renderer holds this creation's lock until removal. Chromium releases it on process death. */
export async function withIdleLaunchDraft(
  scope: string,
  apply: () => Promise<boolean>
): Promise<boolean> {
  if (local.has(scope)) {
    return false
  }
  const manager = locks()
  if (!manager) {
    return apply()
  }
  return manager.request(lockKey(scope), { ifAvailable: true }, (lock) =>
    lock && !local.has(scope) ? apply() : false
  )
}

export function localLaunchMoveTarget(
  scope: string,
  previous?: LaunchMoveTarget
): LaunchMoveTarget | undefined {
  holdPendingCreationDraft(scope)
  const target = targets.get(scope)
  if (target && !previous) {
    setLaunchMoveTarget(scope, target, true)
  }
  return target
}

export function readLaunchMoveTarget(scope: string): LaunchMoveTarget | undefined {
  try {
    return parseLaunchMoveTarget(JSON.parse(localStorage.getItem(prefix + scope) ?? 'null'))
  } catch {
    return undefined
  }
}

export function setLaunchMoveTarget(
  scope: string,
  target?: LaunchMoveTarget,
  hasDraft = false
): void {
  if (!pendingCreationId(scope)) {
    return
  }
  if (target) {
    targets.set(scope, target)
    if (!hasDraft) {
      return
    }
  } else {
    targets.delete(scope)
  }
  try {
    if (target) {
      localStorage.setItem(prefix + scope, JSON.stringify(target))
    } else {
      localStorage.removeItem(prefix + scope)
    }
  } catch {
    // This hint can survive a refused IndexedDB write, but never authorizes deleting the source.
  }
}

export type StrandedLaunchDraftOffer = {
  readonly sourceScope: string
  readonly creationId: string
  readonly draft: Draft
  readonly target?: LaunchMoveTarget
  readonly owner?: Owner
}

export function savedLaunchDraft(
  sourceScope: string,
  draft: Draft,
  journal: NativeChatComposerDraftJournalSnapshot
): StrandedLaunchDraftOffer | undefined {
  const creationId = pendingCreationId(sourceScope)
  if (!creationId || local.has(sourceScope)) {
    return
  }
  const replay = journal.findLast(
    (entry) =>
      'addition' in entry &&
      entry.addition.launchSource === sourceScope &&
      structuredAgentSessionIdOfDraftScope(entry.scopeKey)
  )
  const target =
    draft.launchMoveTarget ??
    readLaunchMoveTarget(sourceScope) ??
    (replay && 'addition' in replay
      ? { destinationScope: replay.scopeKey, owner: replay.addition.owner }
      : undefined)
  return { sourceScope, creationId, draft, target, owner: target?.owner ?? draft.owner }
}

const offers = new Map<string, StrandedLaunchDraftOffer>()
const listeners = new Set<() => void>()

export function subscribeStrandedLaunchDraftOffers(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function hasStrandedLaunchDraftOffers(): boolean {
  return offers.size > 0
}

export function forgetLaunchDraftOffer(scope: string): void {
  if (offers.delete(scope)) {
    notifyLaunchDraftOffers()
  }
}

export function offerLaunchDraft(offer: StrandedLaunchDraftOffer): void {
  offers.set(offer.sourceScope, offer)
  notifyLaunchDraftOffers()
}

export function notifyLaunchDraftOffers(): void {
  listeners.forEach((listener) => listener())
}

export function canRestoreLaunchDraft(offer: StrandedLaunchDraftOffer, owner?: Owner): boolean {
  const expected = offer.owner
  return (
    !expected ||
    (!!owner &&
      owner.executionHostId === expected.executionHostId &&
      getRepoIdFromWorktreeId(owner.workspaceId) === getRepoIdFromWorktreeId(expected.workspaceId))
  )
}

export function findStrandedLaunchDraftForScope(
  scope: string,
  owner?: Owner
): StrandedLaunchDraftOffer | null {
  if (!structuredAgentSessionIdOfDraftScope(scope)) {
    return null
  }
  let latest: StrandedLaunchDraftOffer | null = null
  for (const offer of offers.values()) {
    if (
      canRestoreLaunchDraft(offer, owner) &&
      (!latest || latest.draft.savedAt < offer.draft.savedAt)
    ) {
      latest = offer
    }
  }
  return latest
}

export async function pruneOrphanLaunchHints(
  keep: (scope: string, id: string) => boolean
): Promise<void> {
  try {
    const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i))
    for (const key of keys) {
      if (!key?.startsWith(prefix)) {
        continue
      }
      const scope = key.slice(prefix.length)
      const id = pendingCreationId(scope)
      if (!id || keep(scope, id)) {
        continue
      }
      await withIdleLaunchDraft(scope, async () => {
        if (!keep(scope, id)) {
          localStorage.removeItem(key)
        }
        return true
      })
    }
  } catch {
    // Cleanup is optional when the renderer cannot access localStorage or Web Locks.
  }
}

export const strandedLaunchDrafts = () => offers.values()
export const launchDraftOffer = (scope: string) => offers.get(scope)

export function resetLaunchDraftCheckpointsForTests(): void {
  local.forEach((release) => release())
  local.clear()
  retiring.clear()
  targets.clear()
  offers.clear()
  listeners.clear()
}
