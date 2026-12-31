import type { editor as monacoEditor } from 'monaco-editor'
import { createRoot, type Root } from 'react-dom/client'
import type { DiffComment } from '#shared/file-review/diff-comment-types'
import { requestVirtualizedScrollAnchorRecord } from '@/lib/list-interaction/virtualized-scrolling/requestVirtualizedScrollAnchorRecord'
import { COMBINED_DIFF_VIEWPORT_SELECTOR } from '../editor/combined-diff/scroll-viewport/combined-diff-viewport'
import { getDiffCommentExcerpt } from './diff-comment-excerpt'
import { installDiffCommentZoneMouseDownStopper } from './diff-comment-zone-mouse-events'
import { wasNoteBoxLeftInUse } from './note-edit-focus'

export type ZoneEntry = {
  zoneId: string
  domNode: HTMLElement
  // Retain the delegate because Monaco re-reads its mutated heightInPx on layoutZone.
  delegate: monacoEditor.IViewZone
  root: Root
  disposeMouseDownStopper: () => void
  lastRenderSignature: string
  // Use the first onDomNodeTop as the layout signal for scroll-to-note instead of polling.
  laidOut: boolean
}

export type SubmittedDiffComment = Pick<
  DiffComment,
  'body' | 'lineNumber' | 'selectedText' | 'startLine'
>

export type DraftZoneEntry = {
  editor: monacoEditor.ICodeEditor
  zoneId: string
  domNode: HTMLElement
  marginDomNode: HTMLElement
  delegate: DraftZoneDelegate
  root: Root
  draft: { lineNumber: number; startLine?: number }
  // The model lines `draft` was placed on; a refresh maps the draft through the edit from these.
  baseLines: string[]
  // Read once when the box opens; by the time of a save, the noted lines may be gone.
  selectedText: string | undefined
  body: string
  createComment: (args: SubmittedDiffComment) => Promise<boolean>
  // A save is in flight: the body must not be carried to another card, or the note could post twice.
  submitting: boolean
  disposeMouseDownStopper: () => void
}

// Card chrome + per-line body height; used by the initial estimate and the live resize, so keep in lockstep.
export const ZONE_CHROME_PX = 68
export const ZONE_LINE_PX = 20
export const ZONE_MIN_PX = 88
const DRAFT_ZONE_DEFAULT_HEIGHT = 152

/** Below Monaco's default of 10000, so notes sit right under their line, above removed code. */
export const NOTE_ZONE_ORDINAL = 0

type ResizableZoneEntry = {
  zoneId: string
  domNode: HTMLElement
  delegate: monacoEditor.IViewZone
}

// Resize through the delegate; Monaco re-reads heightInPx during layoutZone.
export function resizeDiffCommentZone(
  editor: monacoEditor.ICodeEditor,
  entry: ResizableZoneEntry
): void {
  const child = entry.domNode.firstElementChild
  const wrapperStyle = window.getComputedStyle(entry.domNode)
  const verticalPadding =
    Number.parseFloat(wrapperStyle.paddingTop) + Number.parseFloat(wrapperStyle.paddingBottom)
  // Monaco pins the zone’s old height, so scrollHeight cannot detect shrinking; measure the card plus padding.
  const childHeight = child?.getBoundingClientRect().height ?? 0
  // Detached zones cannot be measured; retain the initial estimate until the observer sees the card.
  if (childHeight <= 0) {
    return
  }
  const measured = Math.ceil(childHeight + verticalPadding)
  if (entry.delegate.heightInPx === measured) {
    return
  }
  entry.delegate.heightInPx = measured
  editor.changeViewZones((acc) => {
    acc.layoutZone(entry.zoneId)
  })
}

type DraftZoneDelegate = monacoEditor.IViewZone & {
  readonly focused: boolean
  focusDraft: () => void
}

function createDraftZoneDelegate(
  dom: HTMLElement,
  marginDom: HTMLElement,
  lineNumber: number,
  restore?: DraftFocusRestore
): DraftZoneDelegate {
  let focused = restore?.focused ?? false
  dom.addEventListener('focusin', () => {
    focused = true
  })
  dom.addEventListener('focusout', () => {
    // Removing a focused zone fires blur before detaching it. Keep ownership through that blur.
    queueMicrotask(() => {
      if (dom.isConnected) {
        focused = dom.contains(document.activeElement)
      }
    })
  })
  if (restore?.focused) {
    // A box waiting out of view is in use until something else in its diff is. Its zone is added first.
    queueMicrotask(() => {
      dom.closest('.monaco-diff-editor')?.addEventListener(
        'focusin',
        () => {
          focused = dom.contains(document.activeElement)
        },
        { once: true }
      )
    })
  }
  let initialized = false
  const focusDraft = (): void => {
    if (initialized) {
      return
    }
    const textarea = dom.querySelector('textarea')
    if (restore?.focused && restore.selection) {
      // Also while the box is out of view, so it keeps its caret if the diff leaves again.
      textarea?.setSelectionRange(...restore.selection)
    }
    if (!textarea || !textarea.getClientRects().length) {
      return
    }
    initialized = true
    // Restoring the caret must not reclaim focus from another control or scroll the diff.
    if (!restore || (focused && document.activeElement === document.body)) {
      textarea.focus({ preventScroll: true })
    }
  }
  return {
    afterLineNumber: lineNumber,
    ordinal: NOTE_ZONE_ORDINAL,
    // Before folded lines Monaco would hide the box, and the note would be typed into the code.
    showInHiddenAreas: true,
    heightInPx: DRAFT_ZONE_DEFAULT_HEIGHT,
    domNode: dom,
    marginDomNode: marginDom,
    suppressMouseDown: false,
    get focused() {
      return focused
    },
    focusDraft
  }
}

/** Scrolls the least that shows the whole box, only while the user is in it. */
export function revealFocusedDiffCommentDraft({ delegate, domNode }: DraftZoneEntry): void {
  if (delegate.focused) {
    domNode.firstElementChild?.scrollIntoView({ block: 'nearest' })
    // A combined diff that is still restoring its old place would scroll back.
    requestVirtualizedScrollAnchorRecord(domNode.closest(COMBINED_DIFF_VIEWPORT_SELECTOR))
  }
}

/** Brings a box the user just opened into view and focuses it at once, so no key reaches the code. */
export function showOpenedDiffCommentDraft(
  editor: monacoEditor.ICodeEditor,
  entry: DraftZoneEntry
): void {
  const { delegate, domNode } = entry
  const boxTop = editor.getBottomForLineNumber(entry.draft.lineNumber)
  let scrollTop = Math.min(
    boxTop,
    boxTop + DRAFT_ZONE_DEFAULT_HEIGHT - editor.getLayoutInfo().height
  )
  editor.render()
  // Monaco hides a zone outside the pane, and a hidden box can't take the focus.
  while (scrollTop < editor.getScrollHeight() && domNode.getClientRects().length === 0) {
    editor.setScrollTop(scrollTop)
    editor.render()
    // Saved notes between the line and its box can push it further down.
    scrollTop += DRAFT_ZONE_DEFAULT_HEIGHT
  }
  delegate.focusDraft()
  revealFocusedDiffCommentDraft(entry)
  // In a combined diff the file's section grows a moment later, which moves the box again.
  const isSectionGrowing = (): boolean =>
    domNode.closest(COMBINED_DIFF_VIEWPORT_SELECTOR) !== null &&
    editor.getLayoutInfo().height < editor.getContentHeight()
  if (isSectionGrowing()) {
    const growth = editor.onDidLayoutChange(() => {
      if (!isSectionGrowing()) {
        growth.dispose()
      }
      editor.render()
      revealFocusedDiffCommentDraft(entry)
    })
  }
}

export type CarriedDiffCommentDraft = Pick<
  DraftZoneEntry,
  'draft' | 'body' | 'createComment' | 'baseLines' | 'selectedText'
> & { focused: boolean; selection?: [number, number] }
type DraftFocusRestore = Pick<CarriedDiffCommentDraft, 'focused' | 'selection'>
export type OpenDiffCommentDraft = (
  draft: DraftZoneEntry['draft'],
  initialBody?: string,
  createComment?: DraftZoneEntry['createComment'],
  restore?: CarriedDiffCommentDraft
) => boolean

const editorsWithOpenDraft = new WeakSet<monacoEditor.ICodeEditor>()

/** Whether this editor shows an unsent note, including one whose save is still in flight. */
export function hasOpenDiffCommentDraft(editor: monacoEditor.ICodeEditor): boolean {
  return editorsWithOpenDraft.has(editor)
}

export function createDiffCommentDraftZoneEntry(
  editor: monacoEditor.ICodeEditor,
  accessor: monacoEditor.IViewZoneChangeAccessor,
  draft: DraftZoneEntry['draft'],
  baseLines: string[],
  initialBody: string,
  createComment: DraftZoneEntry['createComment'],
  restore?: CarriedDiffCommentDraft
): DraftZoneEntry {
  const dom = document.createElement('div')
  dom.className = 'orca-diff-comment-inline'
  const marginDom = document.createElement('div')
  marginDom.className = 'orca-diff-comment-draft-margin'
  const disposeDomMouseDownStopper = installDiffCommentZoneMouseDownStopper(dom)
  const disposeMarginMouseDownStopper = installDiffCommentZoneMouseDownStopper(marginDom)
  const root = createRoot(dom)
  const delegate = createDraftZoneDelegate(dom, marginDom, draft.lineNumber, restore)
  const zoneId = accessor.addZone(delegate)
  editorsWithOpenDraft.add(editor)
  return {
    editor,
    zoneId,
    domNode: dom,
    marginDomNode: marginDom,
    delegate,
    root,
    draft,
    baseLines,
    selectedText: restore ? restore.selectedText : getDiffCommentExcerpt(baseLines, draft),
    body: initialBody,
    createComment,
    submitting: false,
    disposeMouseDownStopper: () => {
      disposeDomMouseDownStopper()
      disposeMarginMouseDownStopper()
    }
  }
}

export function snapshotDiffCommentDraft(entry: DraftZoneEntry): CarriedDiffCommentDraft {
  const textarea = entry.domNode.querySelector('textarea')
  return {
    draft: entry.draft,
    body: entry.body,
    createComment: entry.createComment,
    baseLines: entry.baseLines,
    selectedText: entry.selectedText,
    focused: entry.delegate.focused || (textarea !== null && wasNoteBoxLeftInUse(textarea)),
    selection: textarea ? [textarea.selectionStart, textarea.selectionEnd] : undefined
  }
}

export function teardownDiffCommentDraftZone(entry: DraftZoneEntry, focusEditor: boolean): void {
  editorsWithOpenDraft.delete(entry.editor)
  if (entry.editor.getModel()) {
    entry.editor.changeViewZones((accessor) => accessor.removeZone(entry.zoneId))
  }
  entry.disposeMouseDownStopper()
  queueMicrotask(() => entry.root.unmount())
  if (focusEditor) {
    entry.editor.focus()
  }
}
