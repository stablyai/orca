// A web page's unsaved texts, kept like an editor's swap files: closing a file in another window closes it
// here too, and its text is offered when the file is opened again. A reload or a crash leaves them as well.

import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { unsavedTextOfTab } from '@/runtime/workspace-layout/server/held-draft-entries'
import { getActiveWebEnvironmentOrNull } from '@/web/runtime/client/web-active-environment-ref'
import {
  flushEditorViewsForSave,
  pendingEditorTexts,
  subscribePendingEditorInput
} from '@/store/slices/editor/buffers/editor-pending-flush'
import { editorModelSiblingTabs } from '../save/queue/editor-save-disk-precondition'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import type { PersistedOpenFile } from '#shared/workspace-session/workspace-session-state-types'
import { changeStoredCopies, readStoredCopies, type UnsavedCopy } from './web-unsaved-copy-storage'
import {
  announceCopiesChanged,
  joinUnsavedCopyPages,
  openUnsavedCopyPages,
  unsavedCopyPageId
} from './web-unsaved-copy-pages'
import {
  noteTextsStored,
  showKeptTextsNotice,
  showNotRestoredNotice,
  showNotStoredNotice
} from './web-unsaved-copy-notice'

const WRITE_DELAY_MS = 1_000
/** How long a page without locks gets to answer before its text is taken over. */
const SECOND_LOOK_MS = 2_000

type CopiedFile = Pick<
  PersistedOpenFile,
  'worktreeId' | 'filePath' | 'relativePath' | 'language' | 'lastKnownDiskSignature'
> & { runtimeEnvironmentId?: string | null }

/** Every copy known here, by id. */
let copies: ReadonlyMap<string, UnsavedCopy> = new Map()
let livePages: ReadonlySet<string> = new Set()
/** This page's dirty files and their texts, by file. */
let dirty = new Map<string, UnsavedCopy>()
/** The tabs seen last, for the views of one that has just closed. */
let openTabs: readonly OpenFile[] = []
/** Texts the browser has not stored yet, or refused to: only this page holds them. */
const onlyHere = new Map<string, UnsavedCopy>()
/** Copies the browser refused to remove. */
const unremoved = new Set<string>()
/** Discarded or restored copies the browser refused to remove; not offered again meanwhile. */
const unconsumed = new Map<string, UnsavedCopy>()
/** Grows with each change here, so a read that overlapped one is taken again. */
let changes = 0
let writeTimer: ReturnType<typeof setTimeout> | null = null
let installed = false
const listeners = new Set<() => void>()

const environmentOf = ({ runtimeEnvironmentId }: CopiedFile): string =>
  runtimeEnvironmentId ?? getActiveWebEnvironmentOrNull('loaded')?.id ?? ''

const fileKeyOf = (file: CopiedFile): string =>
  JSON.stringify([environmentOf(file), file.worktreeId, file.filePath])

function copyOf(file: CopiedFile, id: string, content: string): UnsavedCopy {
  return {
    id,
    environmentId: environmentOf(file),
    worktreeId: file.worktreeId,
    filePath: file.filePath,
    relativePath: file.relativePath,
    language: file.language,
    content,
    ...(file.lastKnownDiskSignature ? { diskSignature: file.lastKnownDiskSignature } : {}),
    savedAt: Date.now()
  }
}

const isSameVersion = (one: UnsavedCopy | undefined, other: UnsavedCopy): boolean =>
  one?.savedAt === other.savedAt && one.content === other.content

function updateCopies(change: (next: Map<string, UnsavedCopy>) => void): void {
  const next = new Map(copies)
  change(next)
  copies = next
  listeners.forEach((listener) => listener())
}

/** Offered from here on, whatever the browser stores for them. */
function holdHere(written: readonly UnsavedCopy[]): void {
  updateCopies((next) => {
    for (const copy of written) {
      next.set(copy.id, copy)
      onlyHere.set(copy.id, copy)
      unremoved.delete(copy.id)
    }
  })
}

/** A pairing kept only for this page has another name after a reload: nothing would be offered then. */
const isKeptByPageOnly = (): boolean =>
  getActiveWebEnvironmentOrNull('loaded')?.sessionOnly === true

/** Writes and removes at once; false when the browser refused, so the texts last as long as the page. */
async function store(change: {
  written?: readonly UnsavedCopy[]
  removedIds?: readonly string[]
  consumed?: readonly UnsavedCopy[]
}): Promise<boolean> {
  const { written = [], removedIds = [], consumed = [] } = change
  changes += 1
  updateCopies((next) => {
    for (const id of removedIds) {
      next.delete(id)
      onlyHere.delete(id)
    }
    for (const copy of consumed) {
      for (const held of [next, onlyHere]) {
        if (isSameVersion(held.get(copy.id), copy)) {
          held.delete(copy.id)
        }
      }
    }
  })
  holdHere(written)
  if (isKeptByPageOnly()) {
    return written.length === 0
  }
  try {
    await changeStoredCopies(change)
    removedIds.forEach((id) => unremoved.delete(id))
    consumed.forEach((copy) => unconsumed.delete(copy.id))
    for (const copy of written) {
      if (onlyHere.get(copy.id) === copy) {
        onlyHere.delete(copy.id)
      }
    }
    if (consumed.length > 0 || written.some((copy) => !copy.pageId)) {
      announceCopiesChanged()
    }
    return true
  } catch (error) {
    console.warn('[editor] this browser did not keep an unsaved text', error)
    removedIds.filter((id) => !onlyHere.has(id)).forEach((id) => unremoved.add(id))
    consumed.forEach((copy) => unconsumed.set(copy.id, copy))
    return false
  }
}

/** Also tries again what the browser refused before. */
async function writeNow(): Promise<boolean> {
  // Text still in an open CSV cell changes no store key.
  followStore(useAppStore.getState())
  if (writeTimer) {
    clearTimeout(writeTimer)
    writeTimer = null
  }
  const written = [...onlyHere.values()]
  if (written.length === 0 && unremoved.size === 0 && unconsumed.size === 0) {
    return true
  }
  if (isKeptByPageOnly()) {
    return false
  }
  const isStored = await store({
    written,
    removedIds: [...unremoved],
    consumed: [...unconsumed.values()]
  })
  noteTextsStored(
    isStored,
    written.filter((copy) => copy.pageId)
  )
  return isStored
}

function writeSoon(): void {
  if (!isKeptByPageOnly()) {
    writeTimer ??= setTimeout(() => void writeNow(), WRITE_DELAY_MS)
  }
}

/** A closed tab's text gets a copy of its own, which typing in the reopened file does not replace. */
const closedCopy = ({ pageId: _page, ...copy }: UnsavedCopy): UnsavedCopy => ({
  ...copy,
  id: createNonSecureContextUuid()
})

/** One file can hold several texts: split panes with cells open on it. The first has the plain key. */
const nthKey = (key: string, index: number): string => (index ? `${key}\u0000${index}` : key)
const fileKeyPart = (key: string): string => key.split('\u0000')[0]

/** An unstaged diff saves its editable side to the file, so it holds the file's unsaved text too. */
function textOfTab(state: Pick<AppState, 'editorDrafts'>, file: OpenFile): string | undefined {
  const isUnstagedDiff = file.mode === 'diff' && file.diffSource === 'unstaged'
  return unsavedTextOfTab(state, isUnstagedDiff ? { ...file, mode: 'edit' } : file)
}

/** Typed in the tab's views and not in its draft yet. */
function pendingTextsOf(file: OpenFile): ReturnType<typeof pendingEditorTexts> {
  return pendingEditorTexts(file.id).filter(
    ({ text }) => textOfTab({ editorDrafts: { [file.id]: text } }, file) !== undefined
  )
}

type HeldTexts = { file: OpenFile; typed: Set<string>; behind: Set<string>; draft?: string }

function dirtyFiles(state: Pick<AppState, 'openFiles' | 'editorDrafts'>): {
  texts: Map<string, UnsavedCopy>
  openKeys: Set<string>
} {
  const held = new Map<string, HeldTexts>()
  const openKeys = new Set<string>()
  for (const file of state.openFiles) {
    const key = fileKeyOf(file)
    openKeys.add(key)
    const draft = textOfTab(state, file)
    const pending = pendingTextsOf(file)
    if (draft === undefined && pending.length === 0) {
      continue
    }
    const texts = held.get(key) ?? { file, typed: new Set(), behind: new Set() }
    held.set(key, texts)
    texts.draft ??= draft
    for (const { text, isBehind } of pending) {
      ;(isBehind ? texts.behind : texts.typed).add(text)
    }
  }
  const texts = new Map<string, UnsavedCopy>()
  for (const [key, { file, typed, behind, draft }] of held) {
    // The draft lacks what is still being typed, so typed text stands in for it.
    const current = typed.size > 0 ? [...typed] : draft === undefined ? [] : [draft]
    Array.from(new Set([...current, ...behind])).forEach((text, index) => {
      const at = nthKey(key, index)
      const known = dirty.get(at)
      const isBehind = index >= current.length
      // The disk moving on says nothing new about a text already behind it.
      const isKnown =
        known?.content === text &&
        Boolean(known.isBehind) === isBehind &&
        (isBehind || known.diskSignature === file.lastKnownDiskSignature)
      texts.set(
        at,
        isKnown
          ? known
          : {
              ...copyOf(file, `${unsavedCopyPageId}:${at}`, text),
              pageId: unsavedCopyPageId,
              ...(isBehind ? { isBehind } : {})
            }
      )
    })
  }
  return { texts, openKeys }
}

/** Takes the texts the frames set aside when another window closed their tabs. */
function takeStrandedTexts(state: AppState): UnsavedCopy[] {
  const drafts = Object.values(state.strandedEditorDrafts).flat()
  if (drafts.length === 0) {
    return []
  }
  return drafts.flatMap((draft) =>
    draft.dirtyDraftContent !== undefined
      ? [copyOf(draft, createNonSecureContextUuid(), draft.dirtyDraftContent)]
      : []
  )
}

function followStore(state: AppState): void {
  const before = dirty
  const stranded = takeStrandedTexts(state)
  // A frame sets one text per file aside; an open CSV cell can hold another.
  const strandedTexts = new Set(
    Object.values(state.strandedEditorDrafts)
      .flat()
      .map((draft) => JSON.stringify([fileKeyOf(draft), draft.dirtyDraftContent]))
  )
  const { texts, openKeys } = dirtyFiles(state)
  const written = [...stranded]
  const removedIds: string[] = []
  // A renamed or moved file: its text turns up under another name in the same update.
  const movedTexts = new Set(
    [...texts].flatMap(([key, { content }]) => (before.has(key) ? [] : [content]))
  )
  const leftTexts = new Set<string>()
  const leftFileTexts = new Set<string>()
  for (const [key, copy] of before) {
    if (texts.has(key)) {
      continue
    }
    leftTexts.add(copy.content)
    leftFileTexts.add(JSON.stringify([fileKeyPart(key), copy.content]))
    removedIds.push(copy.id)
    // Saved or dropped here: its tab is still open, only clean. A tab gone with its text keeps it.
    if (
      !strandedTexts.has(JSON.stringify([fileKeyPart(key), copy.content])) &&
      !openKeys.has(fileKeyPart(key)) &&
      !movedTexts.has(copy.content)
    ) {
      written.push(closedCopy(copy))
    }
  }
  // A closed tab's views are still mounted here: keys typed since the last write are only in them.
  const ids = new Set(state.openFiles.map(({ id }) => id))
  for (const file of openTabs.filter(({ id }) => !ids.has(id))) {
    const key = fileKeyOf(file)
    for (const { text, isBehind } of pendingTextsOf(file)) {
      const fileText = JSON.stringify([key, text])
      if (!leftFileTexts.has(fileText) && !strandedTexts.has(fileText)) {
        const copy = copyOf(file, createNonSecureContextUuid(), text)
        written.push(isBehind ? { ...copy, isBehind } : copy)
      }
    }
  }
  openTabs = state.openFiles
  const typed = [...texts].flatMap(([key, copy]) => (before.get(key) === copy ? [] : [copy]))
  // In one change with the old name's copy: a page dying in between must not leave neither.
  const moved = typed.filter(({ content }) => leftTexts.has(content))
  dirty = texts
  if (written.length > 0 || removedIds.length > 0) {
    const isStored = store({ written: [...written, ...moved], removedIds })
    // The frames set no emptied file aside, but its tab closed all the same.
    const closed = written.filter((copy) => stranded.includes(copy) || copy.content === '')
    if (closed.length > 0) {
      void isStored.then((kept) => showKeptTextsNotice(closed, kept))
    }
  }
  if (typed.length > 0) {
    holdHere(typed.filter((copy) => !moved.includes(copy)))
    writeSoon()
  }
  if (Object.keys(state.strandedEditorDrafts).length > 0) {
    state.settleRecoveredStrandedEditorDrafts(
      new Set(Object.values(state.strandedEditorDrafts).flat())
    )
  }
}

async function refresh(): Promise<void> {
  try {
    livePages = await openUnsavedCopyPages()
    let stored: UnsavedCopy[]
    let readAt: number
    do {
      readAt = changes
      stored = await readStoredCopies()
    } while (readAt !== changes)
    updateCopies((next) => {
      next.clear()
      for (const copy of [...stored, ...onlyHere.values()]) {
        if (!isSameVersion(unconsumed.get(copy.id), copy)) {
          next.set(copy.id, copy)
        }
      }
    })
    // Another page took it for a closed one's, or the browser refused it before.
    const missing = [...dirty.values()].filter(({ id }) => !copies.has(id))
    if (missing.length > 0) {
      holdHere(missing)
    }
    if (onlyHere.size > 0 || unremoved.size > 0 || unconsumed.size > 0) {
      writeSoon()
    }
  } catch (error) {
    console.warn('[editor] could not read the kept unsaved texts', error)
  }
}

/** From startup on. */
export function keepUnsavedTextsInBrowser(): void {
  if (installed) {
    return
  }
  installed = true
  joinUnsavedCopyPages(() => void refresh())
  void refresh()
  followStore(useAppStore.getState())
  let shownIds = new Set(useAppStore.getState().openFiles.map(({ id }) => id))
  subscribeAppStoreKeys(['openFiles', 'editorDrafts', 'strandedEditorDrafts'], () => {
    const state = useAppStore.getState()
    followStore(state)
    const ids = new Set(state.openFiles.map(({ id }) => id))
    if ([...ids].some((id) => !shownIds.has(id))) {
      void refresh()
    }
    shownIds = ids
  })
  subscribePendingEditorInput(writeSoon)
  window.addEventListener('pagehide', () => void writeNow())
  document.addEventListener('visibilitychange', () => {
    void (document.visibilityState === 'hidden' ? writeNow() : refresh())
  })
}

export function subscribeUnsavedCopies(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** The newest kept text to offer for an open file. */
export function offeredUnsavedCopy(file: OpenFile): UnsavedCopy | null {
  let newest: UnsavedCopy | null = null
  for (const copy of copies.values()) {
    if (
      copy.filePath === file.filePath &&
      copy.worktreeId === file.worktreeId &&
      copy.environmentId === environmentOf(file) &&
      copy.pageId !== unsavedCopyPageId &&
      !(copy.pageId && livePages.has(copy.pageId)) &&
      (!newest || copy.savedAt > newest.savedAt)
    ) {
      newest = copy
    }
  }
  return newest
}

export function discardUnsavedCopy(copy: UnsavedCopy): void {
  void store({ consumed: [copy] })
}

/** Without locks a busy page can miss the first roll call, so ask again before taking its text. */
async function isStillTypedElsewhere({ pageId }: UnsavedCopy): Promise<boolean> {
  if (!pageId || navigator.locks) {
    return false
  }
  const pages = await openUnsavedCopyPages(SECOND_LOOK_MS)
  if (!pages.has(pageId)) {
    return false
  }
  livePages = pages
  updateCopies(() => {})
  return true
}

/** The banner's Discard. */
export async function discardOfferedCopy(copy: UnsavedCopy): Promise<void> {
  if (!(await isStillTypedElsewhere(copy))) {
    discardUnsavedCopy(copy)
  }
}

/** The open file, while text can be put into it. */
function writableFile(fileId: string): OpenFile | undefined {
  return useAppStore
    .getState()
    .openFiles.find(
      ({ id, readOnly, csvPreviewOnly }) =>
        id === fileId && readOnly !== true && csvPreviewOnly !== true
    )
}

/** Everything typed in the file so far, in a copy of its own; false when a view kept edits back. */
async function backUpTypedText(fileId: string, restored: string): Promise<boolean> {
  let backup: UnsavedCopy | null = null
  for (;;) {
    if (!(await flushEditorViewsForSave(useAppStore.getState, fileId))) {
      return false
    }
    const file = writableFile(fileId)
    const typed = file && dirty.get(fileKeyOf(file))
    if (!typed || typed.content === restored || typed.content === backup?.content) {
      return true
    }
    // Typed on while the last backup was written: that one is a stale half of this text.
    const consumed: UnsavedCopy[] = backup ? [backup] : []
    backup = closedCopy(typed)
    if (!(await store({ written: [backup], consumed }))) {
      showNotStoredNotice([backup])
    }
  }
}

/** Puts the kept text back as unsaved edits. Text typed meanwhile is kept in its place. */
export async function restoreUnsavedCopy(
  file: OpenFile,
  copy: UnsavedCopy,
  isChangedOnDisk: boolean
): Promise<void> {
  if (await isStillTypedElsewhere(copy)) {
    return
  }
  // A view can refuse to hand over an edit in progress, such as a cell the file cannot hold.
  if (!(await backUpTypedText(file.id, copy.content).catch(() => false))) {
    showNotRestoredNotice()
    return
  }
  const live = writableFile(file.id)
  if (!live) {
    return
  }
  const state = useAppStore.getState()
  for (const tab of editorModelSiblingTabs(state, live)) {
    if (copy.diskSignature) {
      state.setLastKnownDiskSignature(tab.id, copy.diskSignature)
    }
    state.setEditorDraft(tab.id, copy.content)
    state.markFileDirty(tab.id, true)
    if (isChangedOnDisk) {
      state.setExternalMutation(tab.id, 'changed')
    }
  }
  if (dirty.get(fileKeyOf(live))?.content !== copy.content) {
    return
  }
  // Only once the open file's own copy is kept as safely as this one.
  if ((await writeNow()) || onlyHere.get(copy.id) === copy) {
    discardUnsavedCopy(copy)
  }
}
