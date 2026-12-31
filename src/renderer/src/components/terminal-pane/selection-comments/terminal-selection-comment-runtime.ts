import type { CommentAnchorResolution } from './terminal-selection-comment-geometry'
import {
  createInitialPromptPresenceState,
  hasPromptPresence,
  updatePromptPresence,
  type PromptPresenceState
} from './terminal-selection-comment-policy'

export type AnchorMarkerLike = {
  readonly line: number
  readonly isDisposed: boolean
  dispose(): void
  onDispose?: (listener: () => void) => { dispose(): void }
}

export type AnchorTerminalLike = {
  readonly buffer: {
    readonly active: {
      readonly type: string
      readonly baseY: number
      readonly cursorY: number
    }
  }
  registerMarker(cursorYOffset?: number): AnchorMarkerLike | undefined
}

export type SubmittedCommentVersion = {
  id: string
  updatedAt: number
}

type PastedCommentBatchRecord = {
  paneKey: string
  ptyId: string | null
  providerSessionId: string | null
  versions: readonly SubmittedCommentVersion[]
}

type ManagedAnchor = {
  marker: AnchorMarkerLike
  expired: boolean
  disposeSubscription: { dispose(): void } | null
}

type PaneRuntimeEntry = {
  submissionInFlight: boolean
  submissionListeners: Set<() => void>
  promptPresence: PromptPresenceState
  draftAnchor: ManagedAnchor | null
  commentAnchors: Map<string, ManagedAnchor>
  pastedBatch: PastedCommentBatchRecord | null
}

function createPaneRuntimeEntry(): PaneRuntimeEntry {
  return {
    submissionInFlight: false,
    submissionListeners: new Set(),
    promptPresence: createInitialPromptPresenceState(),
    draftAnchor: null,
    commentAnchors: new Map(),
    pastedBatch: null
  }
}

function registerManagedAnchor(
  terminal: AnchorTerminalLike,
  targetLine: number
): ManagedAnchor | null {
  const buffer = terminal.buffer.active
  if (buffer.type !== 'normal') {
    return null
  }
  const marker = terminal.registerMarker(targetLine - (buffer.baseY + buffer.cursorY))
  if (!marker) {
    return null
  }
  const managed: ManagedAnchor = {
    marker,
    expired: marker.isDisposed || marker.line < 0,
    disposeSubscription: null
  }
  if (typeof marker.onDispose === 'function') {
    managed.disposeSubscription = marker.onDispose(() => {
      managed.expired = true
    })
  }
  return managed
}

function disposeManagedAnchor(anchor: ManagedAnchor | null): void {
  if (!anchor) {
    return
  }
  anchor.disposeSubscription?.dispose()
  anchor.disposeSubscription = null
  if (!anchor.marker.isDisposed) {
    anchor.marker.dispose()
  }
}

function resolveManagedAnchor(anchor: ManagedAnchor): CommentAnchorResolution {
  if (anchor.expired || anchor.marker.isDisposed || anchor.marker.line < 0) {
    anchor.expired = true
    return { status: 'expired' }
  }
  return { status: 'anchored', line: anchor.marker.line }
}

function sameSubmittedVersions(
  left: readonly SubmittedCommentVersion[],
  right: readonly SubmittedCommentVersion[]
): boolean {
  if (left.length !== right.length) {
    return false
  }
  return left.every(
    (item, index) => item.id === right[index]?.id && item.updatedAt === right[index]?.updatedAt
  )
}

function notifySubmissionListeners(entry: PaneRuntimeEntry): void {
  for (const listener of Array.from(entry.submissionListeners)) {
    listener()
  }
}

/** Pane-scoped runtime state (locks, prompt presence, live xterm anchors, paste progress) surviving tab hide/show. */
export function createTerminalSelectionCommentRuntime() {
  const entries = new Map<string, PaneRuntimeEntry>()

  const getOrCreate = (paneKey: string): PaneRuntimeEntry => {
    let entry = entries.get(paneKey)
    if (!entry) {
      entry = createPaneRuntimeEntry()
      entries.set(paneKey, entry)
    }
    return entry
  }

  return {
    tryAcquireSubmissionLock(paneKey: string): boolean {
      const entry = getOrCreate(paneKey)
      if (entry.submissionInFlight) {
        return false
      }
      entry.submissionInFlight = true
      notifySubmissionListeners(entry)
      return true
    },

    releaseSubmissionLock(paneKey: string): void {
      const entry = entries.get(paneKey)
      if (!entry || !entry.submissionInFlight) {
        return
      }
      entry.submissionInFlight = false
      notifySubmissionListeners(entry)
    },

    isSubmissionInFlight(paneKey: string): boolean {
      return entries.get(paneKey)?.submissionInFlight === true
    },

    subscribeSubmissionState(paneKey: string, listener: () => void): () => void {
      const entry = getOrCreate(paneKey)
      entry.submissionListeners.add(listener)
      return () => {
        const current = entries.get(paneKey)
        current?.submissionListeners.delete(listener)
      }
    },

    observeTerminalInput(paneKey: string, data: string): void {
      const entry = getOrCreate(paneKey)
      const next = updatePromptPresence(entry.promptPresence, data)
      entry.promptPresence = next
      if (next.lastChunkResetPrompt) {
        entry.pastedBatch = null
      }
    },

    hasTypedPromptText(paneKey: string): boolean {
      const entry = entries.get(paneKey)
      return entry ? hasPromptPresence(entry.promptPresence) : false
    },

    resetPromptPresence(paneKey: string): void {
      const entry = entries.get(paneKey)
      if (entry) {
        entry.promptPresence = createInitialPromptPresenceState()
      }
    },

    captureDraftAnchor(paneKey: string, terminal: AnchorTerminalLike, startLine: number): void {
      const entry = getOrCreate(paneKey)
      disposeManagedAnchor(entry.draftAnchor)
      entry.draftAnchor = registerManagedAnchor(terminal, startLine)
    },

    readDraftAnchor(paneKey: string): CommentAnchorResolution | undefined {
      const draftAnchor = entries.get(paneKey)?.draftAnchor
      return draftAnchor ? resolveManagedAnchor(draftAnchor) : undefined
    },

    promoteDraftAnchorToComment(paneKey: string, commentId: string): number | null {
      const entry = entries.get(paneKey)
      if (!entry?.draftAnchor) {
        return null
      }
      const draftAnchor = entry.draftAnchor
      entry.draftAnchor = null
      const previous = entry.commentAnchors.get(commentId) ?? null
      if (previous && previous !== draftAnchor) {
        disposeManagedAnchor(previous)
      }
      entry.commentAnchors.set(commentId, draftAnchor)
      const resolved = resolveManagedAnchor(draftAnchor)
      return resolved.status === 'anchored' ? resolved.line : null
    },

    disposeDraftAnchor(paneKey: string): void {
      const entry = entries.get(paneKey)
      if (!entry?.draftAnchor) {
        return
      }
      disposeManagedAnchor(entry.draftAnchor)
      entry.draftAnchor = null
    },

    ensureCommentAnchor(
      paneKey: string,
      terminal: AnchorTerminalLike,
      commentId: string,
      startLine: number
    ): void {
      const entry = getOrCreate(paneKey)
      if (entry.commentAnchors.has(commentId)) {
        return
      }
      const anchor = registerManagedAnchor(terminal, startLine)
      if (anchor) {
        entry.commentAnchors.set(commentId, anchor)
      }
    },

    readCommentAnchors(paneKey: string): ReadonlyMap<string, CommentAnchorResolution> {
      const entry = entries.get(paneKey)
      const resolved = new Map<string, CommentAnchorResolution>()
      if (!entry) {
        return resolved
      }
      for (const [commentId, anchor] of entry.commentAnchors) {
        resolved.set(commentId, resolveManagedAnchor(anchor))
      }
      return resolved
    },

    disposeCommentAnchor(paneKey: string, commentId: string): void {
      const entry = entries.get(paneKey)
      if (!entry) {
        return
      }
      const anchor = entry.commentAnchors.get(commentId) ?? null
      if (anchor) {
        entry.commentAnchors.delete(commentId)
        disposeManagedAnchor(anchor)
      }
    },

    disposeCommentAnchors(paneKey: string, commentIds: readonly string[]): void {
      const entry = entries.get(paneKey)
      if (!entry) {
        return
      }
      for (const commentId of commentIds) {
        const anchor = entry.commentAnchors.get(commentId) ?? null
        if (anchor) {
          entry.commentAnchors.delete(commentId)
          disposeManagedAnchor(anchor)
        }
      }
    },

    recordPastedBatch(record: PastedCommentBatchRecord): void {
      const entry = getOrCreate(record.paneKey)
      entry.pastedBatch = {
        ...record,
        versions: record.versions.map((item) => ({ id: item.id, updatedAt: item.updatedAt }))
      }
    },

    readMatchingPastedBatch(
      paneKey: string,
      target: { ptyId: string | null; providerSessionId: string | null },
      versions: readonly SubmittedCommentVersion[]
    ): PastedCommentBatchRecord | null {
      const batch = entries.get(paneKey)?.pastedBatch ?? null
      if (!batch) {
        return null
      }
      if (
        batch.paneKey !== paneKey ||
        batch.ptyId !== target.ptyId ||
        batch.providerSessionId !== target.providerSessionId ||
        !sameSubmittedVersions(batch.versions, versions)
      ) {
        return null
      }
      return batch
    },

    clearPastedBatch(paneKey: string): void {
      const entry = entries.get(paneKey)
      if (entry) {
        entry.pastedBatch = null
      }
    },

    disposeTerminal(paneKey: string): void {
      const entry = entries.get(paneKey)
      if (!entry) {
        return
      }
      disposeManagedAnchor(entry.draftAnchor)
      entry.draftAnchor = null
      for (const anchor of entry.commentAnchors.values()) {
        disposeManagedAnchor(anchor)
      }
      entry.commentAnchors.clear()
      entry.pastedBatch = null
      entry.promptPresence = createInitialPromptPresenceState()
      const wasInFlight = entry.submissionInFlight
      entry.submissionInFlight = false
      if (wasInFlight) {
        notifySubmissionListeners(entry)
      }
      entry.submissionListeners.clear()
      entries.delete(paneKey)
    }
  }
}

export type TerminalSelectionCommentRuntime = ReturnType<
  typeof createTerminalSelectionCommentRuntime
>

export const terminalSelectionCommentRuntime = createTerminalSelectionCommentRuntime()
