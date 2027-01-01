import { EDITOR_PARK_SCOPE_ATTR } from '@/components/diff-comments/active-diff-comment-drafts'
import { lastUsedNoteBox } from '@/components/diff-comments/note-edit-focus'
import { COMBINED_DIFF_VIEWPORT_SELECTOR } from '@/components/editor/combined-diff/scroll-viewport/combined-diff-viewport'
import { returnFocusFromBody } from '@/components/languages/focus-return'
import { requestBrowserFocus } from '@/lib/browser/navigation/browser-focus'
import { requestNativeChatComposerFocus } from '@/lib/text-input/focus/native-chat-composer-focus-intent'
import { useAppStore } from '@/store'
import { isEditorTabContentType } from '@/store/slices/editor/tabs/editor-tab-content-type'
import { focusTerminalTabSurface } from '@/lib/pane-manager/pane-focus/focus-terminal-tab-surface'

/** A combined diff has an editor per file, and the first one can be scrolled out of view. */
const CODE_EDITOR_INPUT = `.monaco-editor:not(.original-in-monaco-diff-editor, ${COMBINED_DIFF_VIEWPORT_SELECTOR} *) :is(.native-edit-context, textarea.inputarea)`
/** Where a front editor tab takes the keys. */
const EDITOR_SURFACE = `:is(${CODE_EDITOR_INPUT}, .rich-markdown-editor[contenteditable="true"], .markdown-preview)`

const isFocusUnclaimed = (): boolean => document.activeElement === document.body

/** Gives the keyboard to the workspace's front tab unless something has it. An editor prefers `opener`. */
export function focusFrontPane(
  worktreeId: string,
  opener?: HTMLElement | null,
  /** Also gives it to an editor whose content is still loading, once that shows. */
  { waitForContent = false }: { waitForContent?: boolean } = {}
): void {
  const state = useAppStore.getState()
  const tab = state.getActiveTab(worktreeId)
  if (
    !tab ||
    !isFocusUnclaimed() ||
    // A rename field takes focus a frame after it mounts.
    document.querySelector('[data-tab-rename-input="true"]')
  ) {
    return
  }
  if (tab.contentType === 'terminal') {
    focusTerminalTabSurface(
      tab.entityId,
      state.terminalLayoutsByTabId[tab.entityId]?.activeLeafId,
      // A pane that was just shown may have taken it by then.
      { shouldFocus: isFocusUnclaimed, oneShotChatComposerFocus: true, refreshImeContext: true }
    )
    return
  }
  requestNativeChatComposerFocus(tab.id, { onlyIfFocusUnclaimed: true })
  // An editor or a browser has no such handle: back to where the user typed in it, else to its page.
  returnFocusFromBody(opener)
  if (!isFocusUnclaimed()) {
    return
  }
  const pageId = state.browserTabsByWorktree[worktreeId]?.find(
    ({ id }) => id === tab.entityId
  )?.activePageId
  if (pageId) {
    requestBrowserFocus({ pageId, target: 'webview' })
  } else {
    const scope = `[${EDITOR_PARK_SCOPE_ATTR}="${CSS.escape(tab.id)}"]`
    // Virtual tabs have no text editor to claim a deferred focus request.
    if (
      tab.contentType === 'git-graph' ||
      tab.contentType === 'check-details' ||
      tab.contentType === 'pull-request'
    ) {
      const slot = document.querySelector<HTMLElement>(scope)
      const target = slot?.querySelector<HTMLElement>('[data-editor-viewer-focus]') ?? slot
      target?.focus({ preventScroll: true })
      const request = state.pendingEditorFocusRequest
      if (request?.viewStateId === tab.id && request.fileId === tab.entityId) {
        state.consumeEditorFocusRequest(request.token)
      }
      return
    }
    const diffNode = document.querySelector(`${scope} .monaco-diff-editor`)?.parentElement
    const noteBox = diffNode && lastUsedNoteBox(diffNode)
    if (noteBox) {
      // Never the source instead: the rest of the note would be typed into the file.
      noteBox.focus({ preventScroll: true })
      return
    }
    // A notebook cell being edited takes precedence over its scroll container.
    const surface =
      document.querySelector<HTMLElement>(`${scope} ${EDITOR_SURFACE}`) ??
      document.querySelector<HTMLElement>(
        `${scope} :is([data-csv-owner], [data-pdf-viewport], [data-ipynb-viewport], ${COMBINED_DIFF_VIEWPORT_SELECTOR})`
      )
    if (surface) {
      surface.focus({ preventScroll: true })
    } else if (waitForContent && isEditorTabContentType(tab.contentType)) {
      state.requestFrontEditorFocus(worktreeId, tab)
    }
  }
}
