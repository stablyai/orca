import type { editor as monacoEditor } from 'monaco-editor'
import { createRoot, type Root } from 'react-dom/client'
import type { DiffComment } from '../../../../shared/file-review/diff-comment-types'
import { installDiffCommentZoneMouseDownStopper } from './diff-comment-zone-mouse-events'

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

export type ResizableZoneEntry = {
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

export type DraftZoneDelegate = monacoEditor.IViewZone & {
  readonly focused: boolean
  focusDraft: () => void
}

export function createDraftZoneDelegate(
  dom: HTMLElement,
  marginDom: HTMLElement,
  lineNumber: number,
  restore?: DraftFocusRestore
): DraftZoneDelegate {
  let focused = false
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
  let initialized = false
  const focusDraft = (): void => {
    if (initialized) {
      return
    }
    const textarea = dom.querySelector('textarea')
    if (!textarea || !textarea.getClientRects().length) {
      return
    }
    initialized = true
    // Restoring the caret must not reclaim focus from another control or scroll the diff.
    if (!restore || (restore.focused && document.activeElement === document.body)) {
      textarea.focus(restore ? { preventScroll: true } : undefined)
    }
    if (restore?.focused && restore.selection) {
      textarea.setSelectionRange(...restore.selection)
    }
  }
  return {
    afterLineNumber: lineNumber,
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

export type CarriedDiffCommentDraft = Pick<
  DraftZoneEntry,
  'draft' | 'body' | 'createComment' | 'baseLines'
> & { focused: boolean; selection?: [number, number] }
type DraftFocusRestore = Pick<CarriedDiffCommentDraft, 'focused' | 'selection'>
export type OpenDiffCommentDraft = (
  draft: DraftZoneEntry['draft'],
  initialBody?: string,
  createComment?: DraftZoneEntry['createComment'],
  restore?: CarriedDiffCommentDraft
) => boolean

export function createDiffCommentDraftZoneEntry(
  editor: monacoEditor.ICodeEditor,
  accessor: monacoEditor.IViewZoneChangeAccessor,
  draft: DraftZoneEntry['draft'],
  baseLines: string[],
  initialBody: string,
  createComment: DraftZoneEntry['createComment'],
  restore?: DraftFocusRestore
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
  return {
    editor,
    zoneId,
    domNode: dom,
    marginDomNode: marginDom,
    delegate,
    root,
    draft,
    baseLines,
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
    focused: entry.delegate.focused,
    selection: textarea ? [textarea.selectionStart, textarea.selectionEnd] : undefined
  }
}

export function teardownDiffCommentDraftZone(entry: DraftZoneEntry, focusEditor: boolean): void {
  if (entry.editor.getModel()) {
    entry.editor.changeViewZones((accessor) => accessor.removeZone(entry.zoneId))
  }
  entry.disposeMouseDownStopper()
  queueMicrotask(() => entry.root.unmount())
  if (focusEditor) {
    entry.editor.focus()
  }
}
