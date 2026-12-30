// Which windows' unsaved texts of one file replace each other, and which were typed apart.

import type { PureClientDraft } from '#shared/workspace-session/pure-client-desktop-overlay'
import {
  foldRepeatedEditorFile,
  unsavedDraftFiles
} from '#shared/workspace-session/repeated-editor-files'
import type { PersistedOpenFile } from '#shared/workspace-session/workspace-session-state-types'
import type { PersistedServerOverlay } from './remote-server-desktop-overlay-parse'

type ByWindow = PersistedServerOverlay['byWindow']

/** `continuedElsewhere`: another window took this text over and typed on. */
export type StoredDraft = PureClientDraft & { readonly continuedElsewhere?: true }

/** A window's text as others read it: the stored one it never had stays beside it. */
export function readableDraft(
  { startedHere, continuedElsewhere: _continued, waiting: _waiting, ...file }: StoredDraft,
  stored: PersistedOpenFile | undefined
): PersistedOpenFile {
  return startedHere && stored ? foldRepeatedEditorFile(file, stored) : file
}

/** A window lets go of a text: marks the other windows' copies that are no newer version of it. */
export function markTypedApart(
  byWindow: ByWindow,
  windowKey: string,
  tabKey: string,
  isWindow: (key: string) => boolean,
  folded = false
): void {
  const own = byWindow[windowKey]?.drafts[tabKey]
  for (const [otherKey, { drafts }] of Object.entries(byWindow)) {
    const held = drafts[tabKey]
    if (
      held &&
      otherKey !== windowKey &&
      isWindow(otherKey) &&
      (own?.startedHere ||
        held.continuedElsewhere ||
        (folded && own?.dirtyDraftContent !== held.dirtyDraftContent))
    ) {
      drafts[tabKey] = { ...held, startedHere: true }
    }
  }
}

const holdsEveryText = (
  file: PersistedOpenFile,
  stored: PersistedOpenFile | undefined
): boolean => {
  const texts = new Set(unsavedDraftFiles([file]).map((held) => held.dirtyDraftContent))
  return (
    stored !== undefined &&
    unsavedDraftFiles([stored]).every((held) => texts.has(held.dirtyDraftContent))
  )
}

/**
 * A closing window's text stays beside another window's different one unless that one is known to
 * continue it: a window that typed before its first save to main leaves no mark.
 */
function keepTextOfClosedWindow(
  byWindow: ByWindow,
  windowKey: string,
  tabKey: string,
  isWindow: (key: string) => boolean
): void {
  const closing = byWindow[windowKey]?.drafts[tabKey]
  const others = Object.entries(byWindow).flatMap(([key, { drafts }]) =>
    key !== windowKey && isWindow(key) && drafts[tabKey] ? [drafts] : []
  )
  if (
    !closing ||
    closing.continuedElsewhere ||
    others.some((drafts) => holdsEveryText(drafts[tabKey]!, closing))
  ) {
    return
  }
  for (const drafts of others) {
    drafts[tabKey] = { ...drafts[tabKey]!, startedHere: true }
  }
}

/** Every text of a closing window is kept as above; returns their keys. */
export function keepTextsOfClosedWindow(
  byWindow: ByWindow,
  windowKey: string,
  isWindow: (windowKey: string) => boolean
): string[] {
  const tabKeys = Object.keys(byWindow[windowKey]?.drafts ?? {})
  for (const tabKey of tabKeys) {
    keepTextOfClosedWindow(byWindow, windowKey, tabKey, isWindow)
  }
  return tabKeys
}

/** `sent` as main stores it, noting when two windows type on apart from one text. */
export function draftToStore(
  byWindow: ByWindow,
  windowKey: string,
  tabKey: string,
  sent: PureClientDraft,
  stored: PersistedOpenFile | undefined,
  isWindowLive: ((windowKey: string) => boolean) | undefined
): StoredDraft {
  const before = byWindow[windowKey]?.drafts[tabKey]
  if (!before || sent.startedHere) {
    return sent
  }
  if (before.startedHere && !holdsEveryText(sent, stored)) {
    return { ...sent, startedHere: true }
  }
  if (before.dirtyDraftContent === sent.dirtyDraftContent) {
    return before.continuedElsewhere ? { ...sent, continuedElsewhere: true } : sent
  }
  const others = Object.entries(byWindow).flatMap(([key, { drafts }]) =>
    key !== windowKey && isWindowLive?.(key) && drafts[tabKey] ? [drafts] : []
  )
  if (others.some((drafts) => drafts[tabKey]!.dirtyDraftContent === sent.dirtyDraftContent)) {
    return sent
  }
  for (const drafts of others) {
    if (drafts[tabKey]!.dirtyDraftContent === before.dirtyDraftContent) {
      drafts[tabKey] = { ...drafts[tabKey]!, continuedElsewhere: true }
    }
  }
  return before.continuedElsewhere ? { ...sent, startedHere: true } : sent
}

/** A window took `text` over from another one, so its own is the newer copy from now on. */
export function noteTextTakenOver(byWindow: ByWindow, tabKey: string, text: PureClientDraft): void {
  for (const { drafts } of Object.values(byWindow)) {
    const held = drafts[tabKey]
    if (held?.startedHere && held.dirtyDraftContent === text.dirtyDraftContent) {
      const { startedHere: _startedHere, ...taken } = held
      drafts[tabKey] = taken
    }
  }
}

/** `draft` without `texts`; `inTab`: its own text is a tab's, which stays. */
export function withoutTexts(
  draft: StoredDraft,
  texts: ReadonlySet<string>,
  inTab: boolean
): StoredDraft | null {
  const isKept = (text: string | undefined): boolean => text === undefined || !texts.has(text)
  const { strandedDrafts = [], ...own } = draft
  const waiting = strandedDrafts.filter((file) => isKept(file.dirtyDraftContent))
  if (inTab || isKept(own.dirtyDraftContent)) {
    return waiting.length === strandedDrafts.length
      ? draft
      : { ...own, ...(waiting.length > 0 ? { strandedDrafts: waiting } : {}) }
  }
  const [next, ...others] = waiting
  return next
    ? {
        ...own,
        dirtyDraftContent: next.dirtyDraftContent,
        lastKnownDiskSignature: next.lastKnownDiskSignature,
        ...(others.length > 0 ? { strandedDrafts: others } : {})
      }
    : null
}
