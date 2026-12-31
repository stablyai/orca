import {
  appendToNativeChatComposerDraft,
  readNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { deleteNativeChatComposerDraft } from './native-chat-composer-draft-removal'
import {
  parseDraftPane,
  pendingCreationId,
  structuredAgentSessionIdOfDraftScope
} from '@/store/native-chat/drafts/native-chat-draft-scope'
import { pendingLaunchReceipts } from '@/store/native-chat/drafts/native-chat-launch-draft-checkpoint'
import { preparePendingLaunchDraftMove } from '@/store/native-chat/drafts/native-chat-launch-draft-recovery'
import { mergedDraftAudio, withDraftAudio } from './native-chat-audio-references'
import {
  terminalLeafMovePaneKeys,
  type TerminalLeafMoveRequest
} from '#shared/workspace-layout/terminal-topology/terminal-leaf-move'
import {
  hydrateNativeChatComposerDrafts,
  installMovedPaneDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import {
  flushNativeChatComposerDrafts,
  isChatDraftMoveSettled,
  notePendingChatDraftMove,
  persistNativeChatComposerDraft,
  stillHolds,
  type ChatMoveReconciler
} from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'
import { withNativeChatComposerDraftAddition } from './native-chat-composer-draft-addition'
import { savedForm } from './native-chat-composer-draft-saved-form'
import {
  pendingPaneDraftRecoveries,
  previousPaneDrafts,
  rememberPaneDraftMove,
  preparePaneDraftMove
} from '@/store/native-chat/drafts/native-chat-pane-draft-moves'
import {
  deferredRemovals,
  dirtyScopes,
  hasLocalChange,
  isNativeChatMemoryOnlyDraft,
  installNativeChatDraftRecord,
  load,
  movedRevisions,
  nextSavedAt,
  notifyScope,
  reconcileRestoredImageChecks,
  records,
  resolveNativeChatComposerDraftOwner,
  type NativeChatDraftPosition
} from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import type {
  CopiedPaneDraft,
  NativeChatComposerDraft,
  NativeChatComposerDraftOwner,
  StoredNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-storage'
import {
  moveNativeChatPendingAttachments,
  nativeChatPendingAttachmentSnapshot
} from '@/store/native-chat/attachments/native-chat-pending-attachment-cache'
import {
  clearNativeChatReplyTarget,
  readNativeChatReplyTarget,
  setNativeChatReplyTarget
} from '@/store/native-chat/replies/native-chat-reply-target'
import { moveDictationDraft } from '@/store/slices/dictation/dictation-composer-registry'
import { nativeChatPastedTextOperations } from '@/store/native-chat/drafts/native-chat-pasted-text-reference'
import {
  hasNativeChatStagedFiles,
  moveNativeChatStagedFiles,
  reconcileNativeChatStagedDraft
} from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'

function hasDraftOrAttachments(scope: string): boolean {
  return (
    records.has(scope) ||
    hasNativeChatStagedFiles(scope) ||
    nativeChatPendingAttachmentSnapshot(scope).length > 0
  )
}

// A restarted process cannot claim the previous terminal's draft automatically.
function previousPaneDraft(to: string) {
  if (!previousPaneDrafts.size) {
    return
  }
  const pane = parseDraftPane(to)
  const owner = resolveNativeChatComposerDraftOwner(to)
  if (!pane || !owner?.panePtyId) {
    return
  }
  let found:
    | {
        move: TerminalLeafMoveRequest
        draft: NativeChatComposerDraft
        copyOnly: boolean
      }
    | undefined
  for (const [from, saved] of previousPaneDrafts) {
    const source = parseDraftPane(from)
    if (source?.leafId !== pane.leafId || source.tabId === pane.tabId) {
      continue
    }
    const draft = records.get(from)
    const live = resolveNativeChatComposerDraftOwner(from)
    if (
      !draft ||
      draft.savedAt !== saved.sourceAt ||
      hasLocalChange(from) ||
      (saved.worktreeId && saved.worktreeId !== owner.workspaceId) ||
      (saved.executionHostId && saved.executionHostId !== owner.executionHostId) ||
      [draft.owner, live].some(
        (route) =>
          route &&
          (route.workspaceId !== owner.workspaceId ||
            route.executionHostId !== owner.executionHostId)
      )
    ) {
      continue
    }
    if (found || live?.panePtyId) {
      return
    }
    const move = {
      worktreeId: owner.workspaceId,
      sourceTabId: source.tabId,
      targetTabId: pane.tabId,
      leafId: pane.leafId,
      ptyId: owner.panePtyId
    }
    const copyOnly =
      !saved.worktreeId ||
      !saved.executionHostId ||
      hasLocalChange(to) ||
      hasDraftOrAttachments(to) ||
      !!readNativeChatReplyTarget(to)
    found = { move, draft, copyOnly }
  }
  return found
}

/** The user can copy unassigned input locally, but it must never bind to a host or a process. */
export function previousPaneDraftAction(to: string) {
  const held = previousPaneDraft(to)
  if (!held) {
    return
  }
  const current = () => {
    const next = previousPaneDraft(to)
    return (
      next?.draft === held.draft &&
      next.move.ptyId === held.move.ptyId &&
      next.copyOnly === held.copyOnly &&
      next.move.worktreeId === held.move.worktreeId
    )
  }
  if (held.copyOnly) {
    const { text, images, pastedTextFiles } = held.draft
    if (!text && !images.length) {
      return
    }
    return {
      kind: 'copy' as const,
      read: () =>
        current()
          ? [
              text,
              ...images.map((image) => image.path || image.unavailableName),
              ...Object.values(pastedTextFiles ?? {})
            ]
              .filter(Boolean)
              .join('\n')
          : undefined
    }
  }
  return {
    kind: 'restore' as const,
    restore: () => {
      if (!current()) {
        return false
      }
      moveNativeChatPaneDraft(held.move)
      return true
    }
  }
}

/** An ordinary shell can move during startup. Any saved draft follows once the read finishes. */
export function canMoveNativeChatPaneDraft(scope: string, showingChat: boolean): boolean {
  return (
    (load.hydrated && !load.gaveUp) ||
    (!showingChat && !hasDraftOrAttachments(scope) && !readNativeChatReplyTarget(scope))
  )
}

/** A renderer can go away after main commits but before the frame or command reply arrives. */
export function trackPaneDraftMove(
  from: string,
  worktreeId: string,
  ptyId?: string,
  host?: string
): ReturnType<typeof preparePaneDraftMove> {
  if (!ptyId || (load.hydrated && !load.gaveUp && !records.has(from))) {
    return
  }
  return preparePaneDraftMove(from, worktreeId, ptyId, undefined, host)
}

function movePendingInput(from: string, to: string): void {
  moveNativeChatStagedFiles(from, to)
  if (nativeChatPendingAttachmentSnapshot(from).length) {
    moveNativeChatPendingAttachments(from, to)
  }
  moveDictationDraft(from, to)
  for (const operation of nativeChatPastedTextOperations.values()) {
    if (operation.scopeKey === from) {
      operation.scopeKey = to
    }
  }
}

export function moveNativeChatPaneDraft(move: TerminalLeafMoveRequest, host?: string): void {
  const { from, to } = terminalLeafMovePaneKeys(move)
  if (from === to) {
    return
  }
  const awaitingDraft = !load.hydrated || load.gaveUp
  const draft = records.get(from)
  let previous: CopiedPaneDraft | undefined
  if (awaitingDraft || draft) {
    const targetHost = host ?? resolveNativeChatComposerDraftOwner(to)?.executionHostId
    preparePaneDraftMove(from, move.worktreeId, move.ptyId, to, targetHost)
    previous = rememberPaneDraftMove(from, to)
  }
  if (awaitingDraft) {
    if (!load.editedBeforeLoad.has(from)) {
      pendingPaneDraftRecoveries().set(from, {
        worktreeId: move.worktreeId,
        ptyId: move.ptyId ?? undefined,
        executionHostId: host ?? resolveNativeChatComposerDraftOwner(to)?.executionHostId
      })
    }
    void hydrateNativeChatComposerDrafts()
  }
  const reply = readNativeChatReplyTarget(from)
  if (reply) {
    setNativeChatReplyTarget(to, reply)
    clearNativeChatReplyTarget(from, reply.id)
  }
  movePendingInput(from, to)
  if (!draft) {
    return
  }
  // Partial early appends replay over the unread source when the load lands.
  installNativeChatDraftRecord(from)
  reconcileRestoredImageChecks(from, [])
  if (load.hydrated || load.editedBeforeLoad.has(from)) {
    installMovedPaneDraft(from, to, draft, previous)
    persistNativeChatComposerDraft(to, 'immediate')
  }
  notifyScope(from)
}

/** Transfer the live draft synchronously; storage acknowledgement only governs source cleanup. */
export function moveNativeChatComposerDraft(
  sourceScope: string,
  destinationScope: string,
  owner?: NativeChatComposerDraftOwner,
  position?: (draft: NativeChatComposerDraft) => NativeChatDraftPosition
): void {
  const pending = deferredRemovals.get(sourceScope)
  if (
    sourceScope === destinationScope ||
    isChatDraftMoveSettled(sourceScope, destinationScope) ||
    (pending?.together && pending.destinationScope === destinationScope)
  ) {
    return
  }
  const source = readNativeChatComposerDraft(sourceScope)
  const nonempty = source.text !== '' || source.images.length > 0 || source.targetSelection
  const launch = nonempty && pendingCreationId(sourceScope)
  if (launch) {
    owner ??= resolveNativeChatComposerDraftOwner(destinationScope) ?? source.owner
  }
  const checkpoint = launch && preparePendingLaunchDraftMove(sourceScope, destinationScope, owner)
  const addition = checkpoint
    ? {
        ...withDraftAudio(sourceScope, source),
        owner,
        launchSource: sourceScope,
        transferId: checkpoint.transferId
      }
    : source
  const moving = nonempty && records.get(sourceScope)
  if (moving) {
    // Saved first, so storage holds exactly the revision that moves.
    if (dirtyScopes.has(sourceScope)) {
      flushNativeChatComposerDrafts()
    }
    movedRevisions.set(sourceScope, moving)
  }
  movePendingInput(sourceScope, destinationScope)
  // Between two chats, the write that saves the draft there also removes it here.
  const together = [sourceScope, destinationScope].every(structuredAgentSessionIdOfDraftScope)
  const removeSource = (savedAt: number) =>
    deferredRemovals.set(sourceScope, { destinationScope, savedAt, ...(together && { together }) })
  if (nonempty) {
    if (together) {
      removeSource(nextSavedAt())
      const reconciler = chatMoveReconciler(destinationScope, source.text)
      notePendingChatDraftMove(sourceScope, destinationScope, reconciler)
    }
    const durable = appendToNativeChatComposerDraft(destinationScope, addition, owner, position)
    const destination = records.get(destinationScope)
    const waitForStorage = checkpoint
      ? !isNativeChatMemoryOnlyDraft(sourceScope) &&
        (hasLocalChange(destinationScope) || load.appendsBeforeLoad.has(destinationScope))
      : together
        ? !hasLocalChange(destinationScope)
        : !durable
    if (destination && waitForStorage) {
      removeSource(destination.savedAt)
      if (checkpoint) {
        pendingLaunchReceipts.set(destinationScope, checkpoint.transferId)
      } else if (together) {
        persistNativeChatComposerDraft(destinationScope, 'immediate')
      }
    }
  }
  reconcileNativeChatStagedDraft(destinationScope, records.get(destinationScope))
  deleteNativeChatComposerDraft(sourceScope)
}

type Saved = StoredNativeChatComposerDraft | null
type Span = readonly [number, number]
type R = ChatMoveReconciler
const imgKey = (x: StoredNativeChatComposerDraft['images'][number]) =>
  JSON.stringify([x.id, x.path, x.connectionId, x.unavailableName])
const hasImg = (d: Saved | undefined, k: string) => Boolean(d?.images.some((i) => imgKey(i) === k))
function shiftSpan(cur: string, next: string, [a, b]: Span): Span {
  const [cl, nl, m] = [cur.length, next.length, Math.min(cur.length, next.length)]
  let [p, s] = [0, 0]
  for (let i = 0; i < m && (p === i || s === i); i++) {
    p += Number(p === i && cur[i] === next[i])
    s += Number(s === i && cur[cl - 1 - i] === next[nl - 1 - i])
  }
  const [d, ov, lo] = [nl - cl, p + s > m, m - s]
  const [del, ins] = [ov ? Math.max(0, -d) : cl - s - p, ov ? Math.max(0, d) : nl - p - s]
  const [ok, w] = [(k: number) => k + del <= a || k >= b, (c?: string) => /\w/.test(c ?? '')]
  const at = ov && ok(lo) && (!ok(p) || (ins > 0 && w(next[p]) && !w(next[lo + ins - 1]))) ? lo : p
  const [na, nb] = at <= a ? [at + ins, b + d] : [a, at + del >= b ? at : ins ? a : b + d]
  return at >= b ? [a, b] : at + del <= a ? [a + d, b + d] : na < nb ? [na, nb] : [0, 0]
}
function chatMoveReconciler(to: string, added: string): R {
  const [before, hadLocal, byAt] = [records.get(to), hasLocalChange(to), new Map<number, Span>()]
  const prev = before?.text ?? ''
  let [shown, base, synced]: [Saved, Saved, boolean] = [null, null, false]
  let [committed, syncedOut, syncedRev]: [Saved | undefined, Saved, number] = [undefined, null, -1]
  let [cur, at, span, init]: [string, number, Span, Span] = ['', -1, [0, 0], [0, 0]]
  const observe = (d: Saved) => {
    if (!d) {
      ;[cur, span] = shown ? ['', [0, 0]] : [cur, span]
    } else if (!shown || d.savedAt > at || (!byAt.has(d.savedAt) && d.savedAt === at)) {
      const n = added && d.text !== prev && d.text.endsWith(added) ? added.length : 0
      span = shown ? shiftSpan(cur, d.text, span) : (init = [d.text.length - n, d.text.length])
      byAt.set((([shown, cur, at] = [shown ?? d, d.text, d.savedAt]), at), span)
    }
  }
  const strip = (d: StoredNativeChatComposerDraft, all: readonly R[]) => {
    const spans = all.map((r) => r.span(d)).filter(([a, b]) => a < b)
    if (all.length === 1 && d.text === shown?.text) {
      return spans.length ? prev : d.text
    }
    const merged: [number, number][] = []
    for (const [a, b] of spans.sort((x, y) => x[0] - y[0])) {
      const last = merged.at(-1)
      void (last && a <= last[1] ? (last[1] = Math.max(last[1], b)) : merged.push([a, b]))
    }
    return merged.reduceRight((out, [a, b]) => {
      const [l, r, c] = [out.slice(0, a), out.slice(b), out[a - 1]]
      const sp = c !== '\n' && !/^\s*\n/.test(r) && (c === ' ' || r[0] === ' ') ? ' ' : '\n\n'
      return [l.trimEnd(), r.trimStart()].filter(Boolean).join(sp)
    }, d.text)
  }
  const apply = (stored: Saved, draft: Saved, more: readonly R[] = [], must = false) => {
    if (!must && !more.length && !hadLocal && shown && draft?.savedAt === shown.savedAt) {
      return undefined
    }
    const [all, saw] = [[self, ...more], Boolean(stored && before && stillHolds(stored, before))]
    const text = draft ? strip(draft, all) : ''
    const images = (draft?.images ?? []).filter((x) => !all.some((r) => r.ownImg(x)))
    if (!draft || (!text && !images.length && !draft.targetSelection)) {
      return saw && stored ? null : must ? stored : undefined
    }
    const { document, skillOrigin } =
      (text === draft.text ? draft : !more.length && text === prev ? before : undefined) ?? {}
    const paste = Object.entries(draft.pastedTextFiles ?? {}).filter(([id]) => text.includes(id))
    const pastedTextFiles = paste.length ? Object.fromEntries(paste) : undefined
    const clean = { ...draft, text, images, pastedTextFiles, document, skillOrigin }
    if (!stored || saw) {
      return savedForm(clean) ?? (stored || must ? null : undefined)
    }
    const fills: string[] = []
    const extra = images.filter((x) => {
      const h = stored.images.find((i) => i.id === x.id)
      const fill = h?.unavailableName !== undefined && x.unavailableName === undefined
      return (fill && fills.push(x.id), !h || fill)
    })
    const add = withNativeChatComposerDraftAddition(stored, { ...clean, images: extra, fills })
    const targetSelection = clean.targetSelection ?? stored.targetSelection
    const owner = stored.owner ?? clean.owner
    const savedAt = Math.max(draft.savedAt, stored.savedAt + 1)
    const stagedAudio = mergedDraftAudio(to, clean, to, stored)
    return savedForm({ ...stored, ...add, stagedAudio, targetSelection, owner, savedAt }) ?? null
  }
  const baseFor = (s: Saved) =>
    committed !== undefined && (committed ? stillHolds(s, committed) : s === null) ? base : s
  const self: R = {
    won: false,
    set: observe,
    span: (d) => (observe(d), byAt.get(d.savedAt) ?? shiftSpan(shown?.text ?? '', d.text, init)),
    ownImg: (x) => hasImg(shown, imgKey(x)) && !hasImg(before, imgKey(x)),
    write: (s, d, more, must, rev = -1) =>
      synced && !must && rev >= 0 && rev < syncedRev ? undefined : apply(baseFor(s), d, more, must),
    live: (d, seen, next, m, more, [r, l] = [-1, d?.savedAt ?? -1]) => {
      ;[base, committed] = [baseFor(seen), next === undefined ? committed : next]
      if (m === undefined && synced) {
        const t = next !== undefined ? next : more?.length ? base : undefined
        const same = syncedOut ? Boolean(d && stillHolds(d, syncedOut)) : d === null
        const ok = t !== undefined && same && r >= syncedRev && (!t || !stillHolds(d, t))
        return ok ? ((syncedOut = t), (syncedRev = r), t) : undefined
      }
      const res = m === undefined ? apply(base, d, more) : m
      const out = res === undefined ? base : res
      return ((synced = true), (syncedOut = out), (syncedRev = m === undefined ? l : r), out)
    }
  }
  return self
}
