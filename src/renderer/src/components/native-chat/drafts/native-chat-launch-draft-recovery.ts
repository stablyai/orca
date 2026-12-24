import * as launches from '@/lib/agent-session/launch/structured-agent-session-launch-persistence'
import { savedForm } from './native-chat-composer-draft-saved-form'
import * as memory from './native-chat-composer-draft-memory'
import * as persistence from './native-chat-composer-draft-persistence'
import {
  nativeChatComposerDraftStorage,
  parseStoredNativeChatComposerDraft as parseDraft,
  type NativeChatComposerDraftOwner as Owner,
  type StoredNativeChatComposerDraft as Draft
} from './native-chat-composer-draft-storage'
import {
  journalNativeChatComposerDraftChanges,
  pruneNativeChatComposerDraftJournal as prune,
  snapshotNativeChatComposerDraftJournal,
  type NativeChatComposerDraftJournalSnapshot
} from './native-chat-composer-draft-journal'
import { noteRestoredNativeChatDraft } from './native-chat-draft-attachment-staging'
import {
  launchTransferId,
  pendingCreationId,
  structuredAgentSessionIdOfDraftScope as sessionId,
  type LaunchMoveTarget
} from './native-chat-draft-scope'
import { joinPaneDrafts } from './native-chat-pane-draft-rebase'
import * as checkpoint from './native-chat-launch-draft-checkpoint'

function sameOwner(a: Owner | undefined, b: Owner): boolean {
  return a?.executionHostId === b.executionHostId && a.workspaceId === b.workspaceId
}

export function preparePendingLaunchDraftMove(
  from: string,
  to: string,
  owner?: Owner
): LaunchMoveTarget | undefined {
  if (!pendingCreationId(from) || !sessionId(to) || !owner) {
    return
  }
  checkpoint.holdPendingCreationDraft(from)
  const draft = memory.records.get(from)
  const target = { destinationScope: to, owner, transferId: launchTransferId(from, to) }
  checkpoint.launchTargets.set(from, target)
  if (draft) {
    const prior = draft.launchMoveTarget
    if (prior?.transferId !== target.transferId || !sameOwner(prior.owner, owner)) {
      memory.installNativeChatDraftRecord(from, {
        ...draft,
        launchMoveTarget: target,
        savedAt: memory.nextSavedAt(draft.savedAt)
      })
      memory.dirtyScopes.add(from)
    }
    if (memory.dirtyScopes.has(from)) {
      persistence.persistNativeChatComposerDraft(from, 'immediate')
    }
  }
  return target
}

function merge(destination: Draft | null, source: Draft, target: LaunchMoveTarget): Draft {
  const { launchMoveTarget: _, ...merged } = joinPaneDrafts(destination, {
    ...source,
    launchMoveTarget: target
  })
  return {
    ...merged,
    savedAt: memory.nextSavedAt(merged.savedAt),
    targetSelection: destination?.targetSelection ?? source.targetSelection,
    owner: destination?.owner ?? target.owner
  }
}

function live(target: LaunchMoveTarget): boolean {
  const id = sessionId(target.destinationScope)
  return (
    !!id &&
    sameOwner(memory.resolveNativeChatComposerDraftOwner(target.destinationScope), target.owner) &&
    !launches.hasStructuredAgentLaunchCancellationTombstonePersisted(id)
  )
}

async function commit(from: string, target: LaunchMoveTarget, journal?: Draft): Promise<void> {
  const { destinationScope: to, owner, transferId } = target
  const writes = await Promise.all([from, to].map(persistence.nativeChatComposerDraftWriteSettled))
  if (!writes.every(Boolean)) {
    waiting.add(target)
    return
  }
  const source = memory.records.get(from)
  if (
    !live(target) ||
    checkpoint.recoveringChats.has(to) ||
    memory.unconfirmed.has(to) ||
    memory.hasLocalChange(from)
  ) {
    waiting.add(target)
    return
  }
  // Hold subsequent writes until the transaction has incorporated the latest local edit.
  let contribution: Draft | undefined
  checkpoint.recoveringChats.set(to, {
    owner,
    save(changes) {
      const edit = memory.records.get(to) ?? null
      const merged = contribution && merge(edit, contribution, target)
      const draft = merged ? { ...merged, launchReceipt: transferId } : edit
      changes.set(to, {
        draft: draft && savedForm(draft),
        at: draft?.savedAt ?? memory.nextSavedAt()
      })
    }
  })
  try {
    let result: Draft | null | undefined
    let base: Draft | undefined
    const update = nativeChatComposerDraftStorage().update(
      to,
      (stored, sources, committed) => {
        const saved = parseDraft(sources.get(from))
        const destination = parseDraft(stored)
        if (
          !checkpoint.recoveringChats.get(to) ||
          !live(target) ||
          memory.records.get(from) !== source ||
          saved?.savedAt !== source?.savedAt ||
          (destination?.owner && !sameOwner(destination.owner, owner))
        ) {
          return
        }
        base = memory.records.get(to)
        const latest = memory.hasLocalChange(to) ? (base ?? null) : destination
        if (committed.has(transferId) || destination?.launchReceipt === transferId) {
          result = latest
        } else {
          contribution = journal ?? saved ?? undefined
          if (!contribution) {
            return
          }
          result = merge(latest, contribution, target)
        }
        return result ? savedForm(result) : null
      },
      [from],
      [transferId]
    )
    const durable = await update.then(
      () => true,
      () => false
    )
    if (!checkpoint.recoveringChats.get(to)) {
      return
    }
    if (!durable && (!contribution || !live(target) || memory.records.get(from) !== source)) {
      waiting.add(target)
      return
    }
    if (result === undefined) {
      return
    }
    const current = memory.records.get(to)
    if (current === base) {
      memory.dirtyScopes.delete(to)
    } else {
      const pending = memory.hasLocalChange(to) && contribution
      result = pending ? merge(current ?? null, pending, target) : (current ?? null)
    }
    if (!durable) {
      // The read proved ownership. Keep the unsaved merge visible and the source recoverable.
      checkpoint.pendingLaunchReceipts.set(to, transferId)
      memory.dirtyScopes.add(to)
    } else if (memory.records.get(from) === source) {
      memory.installNativeChatDraftRecord(from)
      noteRestoredNativeChatDraft(from)
      memory.reconcileRestoredImageChecks(from, [])
      if (source) {
        prune(from, source.savedAt)
      }
      memory.notifyScope(from)
      persistence.broadcastDraft(from)
    }
    if (durable && journal) {
      prune(to, journal.savedAt, [transferId])
    }
    noteRestoredNativeChatDraft(to, result ?? undefined)
    memory.reconcileRestoredImageChecks(to, result?.images ?? [], current?.images ?? [])
    memory.installNativeChatDraftRecord(to, result ?? undefined)
    if (current && contribution && result?.text !== current.text) {
      memory.notifyDraftAppend(to, { ...contribution, transferId }, current)
    }
    memory.notifyScope(to)
    if (durable) {
      persistence.broadcastDraft(to)
    }
  } finally {
    checkpoint.recoveringChats.delete(to)
    if (memory.dirtyScopes.has(to)) {
      persistence.flushNativeChatComposerDrafts()
    }
  }
}

const waiting = new Set<LaunchMoveTarget>()

// A refused source checkpoint can leave the journal as the only link to a removed workspace.
export function discardLaunchAdditions(owner: Owner): Map<string, number> {
  const removed = new Map<string, number>()
  if (
    memory.load.hydrated &&
    !waiting.size &&
    !checkpoint.recoveringChats.size &&
    !checkpoint.pendingLaunchReceipts.size
  ) {
    return removed
  }
  for (const [to, active] of checkpoint.recoveringChats) {
    if (active && sameOwner(active.owner, owner)) {
      checkpoint.recoveringChats.set(to, null)
      memory.dirtyScopes.add(to)
    }
  }
  for (const entry of snapshotNativeChatComposerDraftJournal(true)) {
    if (!('addition' in entry) || !sameOwner(entry.addition.owner, owner)) {
      continue
    }
    const { launchSource: from, transferId } = entry.addition
    if (
      from &&
      transferId === launchTransferId(from, entry.scopeKey) &&
      sessionId(entry.scopeKey)
    ) {
      removed.set(from, entry.at)
      prune(from, entry.at, [transferId])
      if (!memory.records.has(from)) {
        journalNativeChatComposerDraftChanges(new Map([[from, { draft: null, at: entry.at }]]))
      }
    }
  }
  return removed
}

// While another window holds the draft lock, coalesce tab updates into a single trailing retry.
const retry = { queued: false, nextAttempt: 0 }
export function retryReadyLaunchDrafts(): void {
  if (waiting.size && !retry.queued && [...waiting].some(live)) {
    retry.queued = true
    setTimeout(() => {
      retry.queued = false
      if ([...waiting].some(live)) {
        retry.nextAttempt = performance.now() + 500
        void recoverLoadedLaunchDrafts()
      }
    }, retry.nextAttempt - performance.now())
  }
}

// Drafts and restored chat tabs can arrive in either order.
export async function recoverLoadedLaunchDrafts(
  entries: NativeChatComposerDraftJournalSnapshot = snapshotNativeChatComposerDraftJournal(),
  expiring?: Map<string, number>
): Promise<void> {
  if (!memory.load.hydrated) {
    return
  }
  waiting.clear()
  const moves = new Map<string, { target: LaunchMoveTarget; journal?: Draft }>()
  for (const [from, { launchMoveTarget: target }] of memory.records) {
    if (
      target &&
      pendingCreationId(from) &&
      target.transferId === launchTransferId(from, target.destinationScope)
    ) {
      moves.set(from, { target })
    }
  }
  for (const entry of entries) {
    if (!('addition' in entry)) {
      continue
    }
    const { launchSource: from, transferId, owner } = entry.addition
    const to = entry.scopeKey
    if (!from || !owner || transferId !== launchTransferId(from, to) || !sessionId(to)) {
      continue
    }
    const saved = memory.records.get(from)
    if (
      saved &&
      (saved.savedAt > entry.at ||
        (saved.launchMoveTarget &&
          (saved.launchMoveTarget.transferId !== transferId ||
            !sameOwner(saved.launchMoveTarget.owner, owner))))
    ) {
      continue
    }
    const journal = parseDraft({ ...entry.addition, savedAt: entry.at })
    if (journal) {
      moves.set(from, { target: { destinationScope: to, owner, transferId }, journal })
    }
  }
  for (const [from, { target, journal }] of moves) {
    // An unresolved source may outlive the normal receipt retention window.
    expiring?.delete(target.transferId)
    if (!live(target)) {
      waiting.add(target)
      continue
    }
    const defer = () => waiting.add(target)
    await checkpoint
      .withIdleLaunchDraft(from, () => commit(from, target, journal), defer)
      .catch(defer)
  }
}
