import type { editor } from 'monaco-editor'
import { translate } from '@/i18n/i18n'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
import {
  getNavigationModelContext,
  registerNavigationModelContext
} from '@/lib/editor/navigation/monaco-code-navigation'
import {
  installEditorNavigationHistoryTracking,
  navigateEditorHistory
} from '@/lib/editor/navigation/monaco-navigation-history-controller'
import { useAppStore } from '@/store/index'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import type { KeybindingActionId } from '../../../../../shared/keybindings/types'
import {
  claimMonacoAppMenuCommand,
  registerAppMenuEditorCommandProvider
} from './app-menu-editor-commands'

function matchesEditorShortcut(actionId: KeybindingActionId, event: KeyboardEvent): boolean {
  return keybindingMatchesAction(
    actionId,
    event,
    getShortcutPlatform(),
    useAppStore.getState().keybindings
  )
}

const IGNORED_MOUSE_HISTORY_SELECTOR =
  'input, textarea, select, [contenteditable], .view-zones, .find-widget, .zone-widget, .monaco-hover, .suggest-widget'

function isIgnoredMouseHistoryTarget(target: EventTarget | null): boolean {
  const element =
    target instanceof Element ? target : target instanceof Node ? target.parentElement : null
  if (!element || element.classList.contains('inputarea')) {
    return false
  }
  if (element instanceof HTMLElement && element.isContentEditable) {
    return true
  }
  return Boolean(element.closest(IGNORED_MOUSE_HISTORY_SELECTOR))
}

export function installEditorHistoryNavigationShortcut(
  target: HTMLElement,
  onNavigate: (direction: 'back' | 'forward') => boolean,
  canHandle?: () => boolean
): () => void {
  const handleKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.isComposing || (canHandle && !canHandle())) {
      return
    }
    let direction: 'back' | 'forward' | null = null
    if (matchesEditorShortcut('editor.navigateBack', event)) {
      direction = 'back'
    } else if (matchesEditorShortcut('editor.navigateForward', event)) {
      direction = 'forward'
    }
    if (!direction || event.repeat) {
      return
    }
    if (onNavigate(direction)) {
      event.preventDefault()
      event.stopPropagation()
    }
  }

  target.addEventListener('keydown', handleKeyDown, true)
  return () => target.removeEventListener('keydown', handleKeyDown, true)
}

function installEditorMouseHistoryButtons(
  target: HTMLElement,
  canHandle: () => boolean,
  onNavigate: (direction: 'back' | 'forward') => boolean
): () => void {
  const isEligible = (event: MouseEvent): boolean =>
    (event.button === 3 || event.button === 4) &&
    !isModalBackdropShown() &&
    canHandle() &&
    !isIgnoredMouseHistoryTarget(event.target)

  const suppress = (event: MouseEvent): void => {
    if (isEligible(event)) {
      event.preventDefault()
      event.stopPropagation()
    }
  }
  const handleMouseUp = (event: MouseEvent): void => {
    if (!isEligible(event)) {
      return
    }
    // Always consume XButton inside a focused editor so Chromium/Electron never triggers native GoBack/GoForward.
    event.preventDefault()
    event.stopPropagation()
    onNavigate(event.button === 3 ? 'back' : 'forward')
  }
  target.addEventListener('mousedown', suppress, true)
  target.addEventListener('mouseup', handleMouseUp, true)
  target.addEventListener('auxclick', suppress, true)
  return () => {
    target.removeEventListener('mousedown', suppress, true)
    target.removeEventListener('mouseup', handleMouseUp, true)
    target.removeEventListener('auxclick', suppress, true)
  }
}

function installEditorWorkspaceSymbolShortcut(
  target: HTMLElement,
  canHandle: () => boolean,
  onOpen: () => void
): () => void {
  const handleKeyDown = (event: KeyboardEvent): void => {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      !canHandle() ||
      !matchesEditorShortcut('editor.goToSymbolInWorkspace', event)
    ) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) {
      onOpen()
    }
  }
  target.addEventListener('keydown', handleKeyDown, true)
  return () => target.removeEventListener('keydown', handleKeyDown, true)
}

/** Wires editor-scoped Navigate Back/Forward (keyboard + Mouse4/Mouse5), Workspace Symbol (`Mod+Shift+S`), and cursor tracking. */
export function installMonacoEditorHistoryBindings(editorInstance: editor.ICodeEditor): () => void {
  const getContext = () => {
    const uri = editorInstance.getModel()?.uri.toString()
    return uri ? getNavigationModelContext(uri) : null
  }
  const container = editorInstance.getContainerDomNode()
  const navigate = (direction: 'back' | 'forward') =>
    navigateEditorHistory(direction, editorInstance, getContext())
  const openWorkspaceSymbols = () => {
    const store = useAppStore.getState()
    if (isModalBackdropShown() || store.activeView !== 'terminal' || !store.activeWorktreeId) {
      return
    }
    store.openModal('quick-open', { initialQuery: '#' })
  }

  const cleanupShortcut = installEditorHistoryNavigationShortcut(container, navigate, () =>
    editorInstance.hasTextFocus()
  )
  const cleanupMouse = installEditorMouseHistoryButtons(
    container,
    () => editorInstance.hasTextFocus(),
    navigate
  )
  const cleanupWorkspaceSymbolShortcut = installEditorWorkspaceSymbolShortcut(
    container,
    () => editorInstance.hasTextFocus(),
    openWorkspaceSymbols
  )
  const workspaceSymbolAction =
    'addAction' in editorInstance && typeof editorInstance.addAction === 'function'
      ? editorInstance.addAction({
          id: 'orca.goToSymbolInWorkspace',
          label: translate(
            'keybindings.title.editorGoToSymbolInWorkspace',
            'Go to symbol in workspace'
          ),
          run: openWorkspaceSymbols
        })
      : null
  const cleanupTracking = installEditorNavigationHistoryTracking(editorInstance, getContext)
  const unregisterAppMenu = registerAppMenuEditorCommandProvider((command) =>
    claimMonacoAppMenuCommand(editorInstance, command)
  )
  return () => {
    cleanupShortcut()
    cleanupMouse()
    cleanupWorkspaceSymbolShortcut()
    workspaceSymbolAction?.dispose()
    cleanupTracking()
    unregisterAppMenu()
  }
}

/** Wires Navigate Back / Forward keybindings and cursor history tracking for both panes of a diff editor. */
export function installMonacoDiffHistoryBindings(
  diffEditor: editor.IStandaloneDiffEditor
): () => void {
  const cleanupOriginal = installMonacoEditorHistoryBindings(diffEditor.getOriginalEditor())
  const cleanupModified = installMonacoEditorHistoryBindings(diffEditor.getModifiedEditor())
  let disposed = false
  return () => {
    if (disposed) {
      return
    }
    disposed = true
    cleanupOriginal()
    cleanupModified()
  }
}

/** Keeps navigation model context registered across model swaps on both panes of a diff editor. */
export function registerDiffNavigationContexts(
  diffEditor: editor.IStandaloneDiffEditor,
  base: { worktreeId: string; filePath: string; relativePath: string }
): () => void {
  const bindPane = (pane: editor.ICodeEditor, diffSide: 'original' | 'modified'): (() => void) => {
    const registerCurrent = (): (() => void) => {
      const model = pane.getModel()
      return model
        ? registerNavigationModelContext(model.uri.toString(), {
            ...base,
            mode: 'diff',
            diffSide
          })
        : () => {}
    }
    let unregister = registerCurrent()
    const sub = pane.onDidChangeModel(() => {
      unregister()
      unregister = registerCurrent()
    })
    return () => {
      sub.dispose()
      unregister()
    }
  }
  const cleanupOriginal = bindPane(diffEditor.getOriginalEditor(), 'original')
  const cleanupModified = bindPane(diffEditor.getModifiedEditor(), 'modified')
  return () => {
    cleanupOriginal()
    cleanupModified()
  }
}
