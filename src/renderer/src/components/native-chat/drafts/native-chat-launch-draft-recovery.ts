import {
  dirtyScopes,
  installNativeChatDraftRecord,
  hasLocalChange,
  nextSavedAt,
  notifyDraftAppend,
  notifyScope,
  reconcileRestoredImageChecks,
  records,
  resolveNativeChatComposerDraftOwner
} from './native-chat-composer-draft-memory'
import {
  broadcastDraft,
  nativeChatComposerDraftWriteSettled,
  persistNativeChatComposerDraft,
  trackDraftWrite
} from './native-chat-composer-draft-persistence'
import {
  nativeChatComposerDraftStorage,
  parseStoredNativeChatComposerDraft as parseDraft,
  type NativeChatComposerDraftOwner as Owner,
  type StoredNativeChatComposerDraft as Draft
} from './native-chat-composer-draft-storage'
import {
  pruneNativeChatComposerDraftJournal,
  type NativeChatComposerDraftJournalSnapshot
} from './native-chat-composer-draft-journal'
import {
  moveNativeChatStagedFiles,
  noteRestoredNativeChatDraft
} from './native-chat-draft-attachment-staging'
import {
  pendingCreationId,
  structuredAgentSessionIdOfDraftScope as sessionId
} from './native-chat-draft-scope'
import { sameNativeChatComposerDraftDocument } from './native-chat-composer-draft-comparison'
import { joinPaneDrafts } from './native-chat-pane-draft-rebase'
import * as launches from './native-chat-launch-draft-checkpoint'
import type { StrandedLaunchDraftOffer as Offer } from './native-chat-launch-draft-checkpoint'

type RecoveryContext = {
  hasLiveCreation: (creationId: string) => boolean
  hasLiveDestinationSession: (id: string, owner?: Owner) => boolean
  isDestinationSessionCancelled: (id: string) => boolean
}

let context: RecoveryContext | undefined
const moving = new Set<string>()

export function configureLaunchDraftRecovery(next: RecoveryContext): void {
  context = next
}

/** Save the address on the source before waiting for the destination composer to mount. */
export function preparePendingLaunchDraftMove(
  scope: string,
  destinationScope: string,
  owner?: Owner
): boolean {
  if (!pendingCreationId(scope) || !sessionId(destinationScope)) {
    return false
  }
  const draft = records.get(scope)
  const previous = draft?.launchMoveTarget
  if (
    previous?.destinationScope !== destinationScope ||
    previous.owner?.workspaceId !== owner?.workspaceId ||
    previous.owner?.executionHostId !== owner?.executionHostId
  ) {
    const launchMoveTarget = { destinationScope, ...(owner ? { owner } : {}) }
    const hasInput = !!(draft?.text || draft?.images.length || draft?.targetSelection)
    if (draft && hasInput) {
      installNativeChatDraftRecord(scope, {
        ...draft,
        launchMoveTarget,
        savedAt: nextSavedAt(draft.savedAt)
      })
      persistNativeChatComposerDraft(scope, 'immediate')
    }
    launches.setLaunchMoveTarget(scope, launchMoveTarget, hasInput)
  } else if (dirtyScopes.has(scope)) {
    persistNativeChatComposerDraft(scope, 'immediate')
  }
  return hasLocalChange(scope)
}

export function clearPendingLaunchDraftMove(scope: string): void {
  launches.setLaunchMoveTarget(scope)
  const draft = records.get(scope)
  if (draft?.launchMoveTarget) {
    const { launchMoveTarget: _, ...rest } = draft
    installNativeChatDraftRecord(scope, { ...rest, savedAt: nextSavedAt(draft.savedAt) })
    persistNativeChatComposerDraft(scope, 'immediate')
  }
}

function merge(destination: Draft | null, input: Draft, owner?: Owner): Draft {
  const { launchMoveTarget: _, ...source } = input
  const text = source.text.trim()
  const present =
    destination &&
    (source.images.length
      ? source.images.every(({ id }) => destination.images.some((image) => image.id === id)) &&
        destination.text.includes(text)
      : text &&
        destination.text.trimEnd().endsWith(text) &&
        (!source.document ||
          !destination.document ||
          sameNativeChatComposerDraftDocument(source.document, destination.document)))
  const draft = present ? destination : joinPaneDrafts(destination, source)
  return { ...draft, owner: destination?.owner ?? owner ?? source.owner }
}

function forgetSource(scope: string, draft: Draft): void {
  launches.forgetLaunchDraftOffer(scope)
  launches.releasePendingCreationDraft(scope)
  installNativeChatDraftRecord(scope)
  noteRestoredNativeChatDraft(scope)
  reconcileRestoredImageChecks(scope, [])
  pruneNativeChatComposerDraftJournal(scope, draft.savedAt)
  notifyScope(scope)
  broadcastDraft(scope)
}

function current(offer: Offer): boolean {
  return (
    records.get(offer.sourceScope) === offer.draft && !context?.hasLiveCreation(offer.creationId)
  )
}

async function commit(offer: Offer, to: string, owner?: Owner): Promise<boolean> {
  const { sourceScope: from, draft } = offer
  const before = records.get(to)
  const editing = hasLocalChange(to)
  const receipt = `launch-move-${offer.creationId}:${to}`
  let result: Draft | null | undefined
  let stale = false
  let applied = false
  await nativeChatComposerDraftStorage().update(
    to,
    (stored, sources, committed) => {
      const source = parseDraft(sources.get(from))
      if (!source || source.savedAt !== draft.savedAt || !current(offer)) {
        stale = !source
        return
      }
      const destination = parseDraft(stored)
      if (
        destination?.owner &&
        (!launches.canRestoreLaunchDraft(offer, destination.owner) ||
          (owner && destination.owner.executionHostId !== owner.executionHostId))
      ) {
        return
      }
      if (committed.has(receipt)) {
        applied = true
        result = destination
      } else {
        const merged = merge(destination, source, owner)
        result = { ...merged, savedAt: nextSavedAt(merged.savedAt) }
      }
      return result
    },
    [from],
    [receipt]
  )
  if (!current(offer)) {
    return false
  }
  if (result === undefined) {
    if (stale) {
      forgetSource(from, draft)
    }
    return false
  }
  const live = records.get(to)
  if (result && !applied) {
    const changed = editing || live !== before
    const installed = changed
      ? { ...merge(live ?? null, draft, owner), savedAt: nextSavedAt(result.savedAt) }
      : result
    moveNativeChatStagedFiles(from, to)
    noteRestoredNativeChatDraft(to, installed)
    reconcileRestoredImageChecks(to, installed.images, live?.images ?? [])
    installNativeChatDraftRecord(to, installed)
    if (changed) {
      persistNativeChatComposerDraft(to, 'immediate')
    }
    if (live && installed.text !== live.text) {
      notifyDraftAppend(to, draft, live)
    }
  }
  forgetSource(from, draft)
  notifyScope(to)
  broadcastDraft(to)
  return true
}

function restore(offer: Offer, to: string, owner?: Owner): Promise<boolean> {
  const from = offer.sourceScope
  if (!sessionId(to) || !launches.canRestoreLaunchDraft(offer, owner) || moving.has(from)) {
    return Promise.resolve(false)
  }
  const pending = Promise.all([from, to].map(nativeChatComposerDraftWriteSettled))
    .then(
      (saved) =>
        saved.every(Boolean) &&
        launches.withIdleLaunchDraft(from, async () => {
          if (!current(offer) || hasLocalChange(from)) {
            return false
          }
          return commit(offer, to, owner)
        })
    )
    .catch(() => false)
    .finally(() => moving.delete(from))
  moving.add(from)
  trackDraftWrite(to, pending)
  return pending
}

export function restoreStrandedLaunchDraft(
  from: string,
  to: string,
  owner?: Owner
): Promise<boolean> {
  const offer = launches.launchDraftOffer(from)
  return offer ? restore(offer, to, owner) : Promise.resolve(false)
}

export async function dismissStrandedLaunchDraft(scope: string): Promise<void> {
  const offer = launches.launchDraftOffer(scope)
  if (!offer || moving.has(scope)) {
    return
  }
  await launches
    .withIdleLaunchDraft(scope, async () => {
      if (!current(offer)) {
        return false
      }
      await nativeChatComposerDraftStorage().remove([scope])
      forgetSource(scope, offer.draft)
      return true
    })
    .catch(() => false)
}

async function tryTarget(offer: Offer): Promise<boolean> {
  const { target, owner } = offer
  const id = target && sessionId(target.destinationScope)
  if (!target || !id || context?.isDestinationSessionCancelled(id)) {
    return false
  }
  const to = target.destinationScope
  if (context && !context.hasLiveDestinationSession(id, owner)) {
    return false
  }
  return restore(offer, to, resolveNativeChatComposerDraftOwner(to) ?? owner)
}

export async function recoverStrandedLaunchDrafts(next: RecoveryContext): Promise<void> {
  configureLaunchDraftRecovery(next)
  for (const offer of launches.strandedLaunchDrafts()) {
    if (next.hasLiveCreation(offer.creationId)) {
      launches.forgetLaunchDraftOffer(offer.sourceScope)
    } else {
      await tryTarget(offer)
    }
  }
}

export async function recoverLoadedLaunchDrafts(
  journal: NativeChatComposerDraftJournalSnapshot
): Promise<void> {
  for (const [sourceScope, draft] of records) {
    const offer = launches.savedLaunchDraft(sourceScope, draft, journal)
    if (!offer || !current(offer)) {
      continue
    }
    const empty = !draft.text && !draft.images.length && !draft.targetSelection
    if (!empty && (await tryTarget(offer))) {
      continue
    }
    await launches
      .withIdleLaunchDraft(sourceScope, async () => {
        if (!current(offer)) {
          return false
        }
        if (empty) {
          await nativeChatComposerDraftStorage().remove([sourceScope])
          forgetSource(sourceScope, draft)
          return true
        }
        launches.offerLaunchDraft(offer)
        return true
      })
      .catch(() => false)
  }
  await launches.pruneOrphanLaunchHints(
    (scope, id) => records.has(scope) || !!context?.hasLiveCreation(id)
  )
}

export function resetLaunchDraftRecoveryForTests(): void {
  context = undefined
  moving.clear()
  launches.resetLaunchDraftCheckpointsForTests()
}
