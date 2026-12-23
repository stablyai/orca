import * as launches from '@/lib/agent-session/launch/structured-agent-session-launch-persistence'
import { savedForm } from './native-chat-composer-draft-saved-form'
import {
  dirtyScopes,
  hasLocalChange,
  installNativeChatDraftRecord,
  load,
  nextSavedAt,
  notifyDraftAppend,
  notifyScope,
  reconcileRestoredImageChecks,
  records,
  resolveNativeChatComposerDraftOwner,
  unconfirmed
} from './native-chat-composer-draft-memory'
import {
  broadcastDraft,
  flushNativeChatComposerDrafts,
  nativeChatComposerDraftWriteSettled,
  persistNativeChatComposerDraft
} from './native-chat-composer-draft-persistence'
import {
  nativeChatComposerDraftStorage,
  parseStoredNativeChatComposerDraft as parseDraft,
  type NativeChatComposerDraftOwner as Owner,
  type StoredNativeChatComposerDraft as Draft
} from './native-chat-composer-draft-storage'
import {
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
import {
  holdPendingCreationDraft,
  launchTargets,
  recoveringChats,
  withIdleLaunchDraft
} from './native-chat-launch-draft-checkpoint'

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
  holdPendingCreationDraft(from)
  const draft = records.get(from)
  const target = { destinationScope: to, owner, transferId: launchTransferId(from, to) }
  launchTargets.set(from, target)
  if (draft) {
    const prior = draft.launchMoveTarget
    if (prior?.transferId !== target.transferId || !sameOwner(prior.owner, owner)) {
      installNativeChatDraftRecord(from, {
        ...draft,
        launchMoveTarget: target,
        savedAt: nextSavedAt(draft.savedAt)
      })
      dirtyScopes.add(from)
    }
    if (dirtyScopes.has(from)) {
      persistNativeChatComposerDraft(from, 'immediate')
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
    savedAt: nextSavedAt(merged.savedAt),
    targetSelection: destination?.targetSelection ?? source.targetSelection,
    owner: destination?.owner ?? target.owner ?? source.owner
  }
}

function live(target: LaunchMoveTarget): boolean {
  const id = sessionId(target.destinationScope)
  return (
    !!id &&
    !launches.hasStructuredAgentLaunchCancellationTombstonePersisted(id) &&
    sameOwner(resolveNativeChatComposerDraftOwner(target.destinationScope), target.owner)
  )
}

async function commit(from: string, target: LaunchMoveTarget, journal?: Draft): Promise<void> {
  const { destinationScope: to, owner, transferId } = target
  const source = records.get(from)
  if (!live(target) || recoveringChats.has(to) || unconfirmed.has(to) || hasLocalChange(from)) {
    return
  }
  // Hold subsequent writes until the transaction has incorporated the latest local edit.
  let contribution: Draft | undefined
  recoveringChats.set(to, (changes) => {
    const edit = records.get(to) ?? null
    const merged = contribution && merge(edit, contribution, target)
    const draft = merged ? { ...merged, launchReceipt: transferId } : edit
    changes.set(to, { draft: draft && savedForm(draft), at: draft?.savedAt ?? nextSavedAt() })
  })
  try {
    let result: Draft | null | undefined
    let base: Draft | undefined
    await nativeChatComposerDraftStorage().update(
      to,
      (stored, sources, committed) => {
        const saved = parseDraft(sources.get(from))
        const destination = parseDraft(stored)
        if (
          !live(target) ||
          records.get(from) !== source ||
          saved?.savedAt !== source?.savedAt ||
          (destination?.owner && !sameOwner(destination.owner, owner))
        ) {
          return
        }
        base = records.get(to)
        const latest = hasLocalChange(to) ? (base ?? null) : destination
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
    if (result === undefined) {
      return
    }
    const current = records.get(to)
    if (current === base) {
      dirtyScopes.delete(to)
    } else {
      const pending = hasLocalChange(to) && contribution
      result = pending ? merge(current ?? null, pending, target) : (current ?? null)
    }
    if (records.get(from) === source) {
      installNativeChatDraftRecord(from)
      noteRestoredNativeChatDraft(from)
      reconcileRestoredImageChecks(from, [])
      if (source) {
        prune(from, source.savedAt)
      }
      notifyScope(from)
      broadcastDraft(from)
    }
    if (journal) {
      prune(to, journal.savedAt)
    }
    noteRestoredNativeChatDraft(to, result ?? undefined)
    reconcileRestoredImageChecks(to, result?.images ?? [], current?.images ?? [])
    installNativeChatDraftRecord(to, result ?? undefined)
    if (current && contribution && result?.text !== current.text) {
      notifyDraftAppend(to, { ...contribution, transferId }, current)
    }
    notifyScope(to)
    broadcastDraft(to)
  } finally {
    recoveringChats.delete(to)
    if (dirtyScopes.has(to)) {
      flushNativeChatComposerDrafts()
    }
  }
}

// Drafts and restored chat tabs can arrive in either order.
export async function recoverLoadedLaunchDrafts(
  entries: NativeChatComposerDraftJournalSnapshot = snapshotNativeChatComposerDraftJournal(),
  expiring?: Map<string, number>
): Promise<void> {
  if (!load.hydrated) {
    return
  }
  const moves = new Map<string, { target: LaunchMoveTarget; journal?: Draft }>()
  for (const [from, { launchMoveTarget: target }] of records) {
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
    const saved = records.get(from)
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
    const to = target.destinationScope
    // An unresolved source may outlive the normal receipt retention window.
    expiring?.delete(target.transferId)
    if (!live(target)) {
      continue
    }
    const saved = await Promise.all([from, to].map(nativeChatComposerDraftWriteSettled))
    if (saved.every(Boolean)) {
      await withIdleLaunchDraft(from, () => commit(from, target, journal)).catch(() => {})
    }
  }
}
