import { requestBrowserAnnotationSendMenu } from '@/lib/browser-annotation-send-shortcut'
import { isEditableKeyboardTarget } from '@/components/browser-pane/host-guest/input/browser-keyboard'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { canRevealRightSidebar } from '@/components/right-sidebar/visibility/right-sidebar-visibility'
import { getSelectedTextForFileSearch } from '../../lib/files/search/file-search-selection'
import { registerAppCommandDispatcher } from '@/lib/app-commands/app-command-dispatch'
import { executePluginCommand } from '@/lib/plugins/commands/plugin-command-execution'
import { runBuiltInOrReplacement } from '@/lib/plugins/commands/plugin-command-replacements'
import {
  findPluginCommandForKeybinding,
  globalShortcutTargetYields
} from '@/lib/plugins/commands/plugin-command-keybindings'
import { shouldMinimizeFloatingWorkspacePanelOnCloseShortcut } from '@/components/floating-terminal/workspace/floating-workspace-terminal-actions'
import { showTerminalShortcutCaptureNotification } from '@/lib/notifications/terminal-shortcut-capture-notification'
import { selectedExplorerFolderIncludeGlob } from '../../components/right-sidebar/file-explorer/content-search/file-search-include-pattern'
import { useRunnablePluginCommands } from '@/lib/plugins/commands/plugin-command-board-alias'
import { useAppStore } from '../../store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { keybindingMatchesAction } from '../../../../shared/keybindings/matching'
import type {
  KeybindingActionId,
  KeybindingContext,
  PhysicalModifierToken
} from '../../../../shared/keybindings/types'
import {
  DEFERRED_APP_ACTIONS_NO_PLUGINS,
  DEFERRED_APP_ACTIONS_WITH_PLUGINS,
  createBareOrShiftOnlyKeybindingMatcher,
  dispatchLazyAppActions
} from './global-keybinding-fast-path'
import { createKeyboardDoubleTapReader } from './keyboard-double-tap-reader'
import { createSecondaryWindowShortcutRouter } from './secondary-window-shortcut-routing'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { shortcutPlatform } from '../../app-shell/chrome/app-window-chrome'
import {
  createAppCommandHandlers,
  getKeybindingContext,
  type AppShortcutState,
  type ShortcutDispatchInput
} from '../../lib/app-commands/app-command-handlers'
import { useAppShortcutActions } from './use-app-shortcut-actions'
import type { AppChromeLayout } from '../../app-shell/chrome/use-app-chrome-layout'
import type { FloatingWorkspacePanelState } from '../../components/floating-terminal/workspace/use-floating-workspace-panel'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { selectFloatingWorkspaceShortcutsActive } from '@/store/slices/keybindings/floating-workspace-shortcuts-selector'
import { isAgentTerminalPreviewTarget } from '../../components/dashboard/terminal-preview/agent-terminal-preview-target'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'

/** Register window listeners once; each key event reads the latest committed shortcut state through a ref. */
export function useGlobalKeybindings(args: {
  layout: AppChromeLayout
  floatingWorkspace: FloatingWorkspacePanelState
}): void {
  const { layout, floatingWorkspace } = args
  const actions = useAppShortcutActions()
  const keybindings = useAppStoreKey('keybindings')
  const floatingWorkspaceShortcutsActive = useAppStore(selectFloatingWorkspaceShortcutsActive)
  const terminalShortcutPolicy = useAppStoreKey(
    'settings',
    (settings) => settings?.terminalShortcutPolicy
  )
  const pluginCommands = useRunnablePluginCommands()

  const shortcutState: Omit<AppShortcutState, 'activeWorktreeId'> = {
    activeView: layout.activeView,
    actions,
    creationLayoutActive: layout.creationLayoutActive,
    floatingWorkspaceShortcutsActive,
    floatingTerminalOpen: floatingWorkspace.open,
    floatingVisibleTabCount: floatingWorkspace.visibleTabCount,
    keybindings,
    openFloatingWorkspaceMaximized: floatingWorkspace.openMaximized,
    pluginCommands,
    setFloatingTerminalOpen: floatingWorkspace.setOpenWithFocus,
    terminalShortcutPolicy,
    workspaceChromeActive: layout.workspaceChromeActive
  }
  const shortcutStateRef = useRef(shortcutState)
  // Mirror committed state before discrete key events; render-phase writes could leak discarded renders.
  useLayoutEffect(() => {
    shortcutStateRef.current = shortcutState
  })

  useEffect(() => {
    const doubleTapReader = createKeyboardDoubleTapReader()
    const canSkipPlainKeystroke = createBareOrShiftOnlyKeybindingMatcher(shortcutPlatform)
    const notifyTerminalCapture = (
      actionId: KeybindingActionId,
      context: KeybindingContext,
      {
        keybindings,
        terminalShortcutPolicy
      }: Pick<AppShortcutState, 'keybindings' | 'terminalShortcutPolicy'>
    ): void => {
      if (context !== 'terminal' || (terminalShortcutPolicy ?? 'orca-first') !== 'orca-first') {
        return
      }
      showTerminalShortcutCaptureNotification({
        actionId,
        platform: shortcutPlatform,
        keybindings
      })
    }
    const routeSecondaryWindowShortcut = isSecondaryAppWindow()
      ? createSecondaryWindowShortcutRouter(notifyTerminalCapture)
      : null

    // The active worktree is read at dispatch: App deliberately does not re-render on workspace switches.
    const readShortcutState = (): AppShortcutState => ({
      ...shortcutStateRef.current,
      activeWorktreeId: useAppStore.getState().activeWorktreeId
    })
    const unregisterAppCommandDispatcher = registerAppCommandDispatcher((actionId, source) =>
      (
        createAppCommandHandlers(
          readShortcutState(),
          undefined,
          'app',
          source === 'plugin-host'
        ).get(actionId) ?? (() => false)
      )()
    )

    const dispatchShortcutInput = (input: ShortcutDispatchInput): void => {
      const state = readShortcutState()
      const {
        activeView,
        activeWorktreeId,
        actions,
        creationLayoutActive,
        floatingWorkspaceShortcutsActive,
        floatingTerminalOpen,
        floatingVisibleTabCount,
        keybindings,
        openFloatingWorkspaceMaximized,
        pluginCommands,
        setFloatingTerminalOpen,
        terminalShortcutPolicy
      } = state

      // Other routed owners may run first; never act twice on prevented input.
      if (
        input.defaultPrevented ||
        input.isComposing ||
        input.key === 'Process' ||
        canSkipPlainKeystroke(input, keybindings, pluginCommands)
      ) {
        return
      }
      // Let the focused Settings recorder capture shortcuts without executing them.
      if (
        input.target instanceof Element &&
        input.target.closest('[data-shortcut-recorder-active]') !== null
      ) {
        return
      }
      const context = getKeybindingContext(input.target)

      // Main also intercepts browser-guest shortcuts; renderer handlers cover local focus.

      const matchShortcut = (actionId: KeybindingActionId): boolean =>
        keybindingMatchesAction(actionId, input, shortcutPlatform, keybindings, {
          context,
          terminalShortcutPolicy
        })
      const notifyCapture = (actionId: KeybindingActionId): void =>
        notifyTerminalCapture(actionId, context, state)

      const rightSidebarRevealable = canRevealRightSidebar({ activeView, creationLayoutActive })

      if (matchShortcut('sidebar.search.toggle') && rightSidebarRevealable) {
        // Find in Folder uses the selected folder as an include pattern.
        const includePattern = selectedExplorerFolderIncludeGlob(document.activeElement)
        if (includePattern !== null && activeWorktreeId) {
          input.preventDefault()
          notifyCapture('sidebar.search.toggle')
          runBuiltInOrReplacement('sidebar.search.toggle', () =>
            actions.showRightSidebarSearch({ includePattern })
          )
          return
        }

        const selectedText = getSelectedTextForFileSearch()
        if (selectedText) {
          input.preventDefault()
          notifyCapture('sidebar.search.toggle')
          runBuiltInOrReplacement('sidebar.search.toggle', () =>
            actions.showRightSidebarSearch({ query: selectedText })
          )
          return
        }
      }

      // An empty floating workspace has no tab to close, so Cmd/Ctrl+W hides the overlay before other surfaces act.
      if (
        !isAgentTerminalPreviewTarget(input.target) &&
        keybindingMatchesAction('tab.close', input, shortcutPlatform, keybindings, {
          context: 'app'
        }) &&
        shouldMinimizeFloatingWorkspacePanelOnCloseShortcut({
          floatingTerminalOpen,
          floatingVisibleTabCount
        }) &&
        !isModalBackdropShown()
      ) {
        input.preventDefault()
        setFloatingTerminalOpen(false)
        return
      }

      // A closed floating panel has no handler; honor maximize by opening it pre-maximized.
      if (
        !floatingTerminalOpen &&
        matchShortcut('floatingWorkspace.maximize') &&
        floatingWorkspaceShortcutsActive
      ) {
        input.preventDefault()
        runBuiltInOrReplacement('floatingWorkspace.maximize', openFloatingWorkspaceMaximized)
        return
      }

      const matchOptions = { context, terminalShortcutPolicy }
      const targetYields = (actionId?: KeybindingActionId): boolean =>
        globalShortcutTargetYields(
          input,
          shortcutPlatform,
          keybindings,
          matchOptions,
          actionId,
          floatingWorkspaceShortcutsActive
        )
      const matchAppShortcut = (actionId: KeybindingActionId): boolean =>
        matchShortcut(actionId) && !targetYields(actionId)

      // Reviewed plugin chords beat built-in defaults; in a terminal they follow the terminal shortcut policy like built-ins.
      if (!targetYields()) {
        const pluginCommand = findPluginCommandForKeybinding(
          pluginCommands,
          input,
          shortcutPlatform,
          keybindings,
          Boolean(activeWorktreeId),
          matchOptions,
          floatingWorkspaceShortcutsActive
        )
        if (pluginCommand) {
          input.preventDefault()
          void executePluginCommand(pluginCommand, 'plugin-keybinding').catch(() => {
            toast.error(
              translate('auto.App.pluginCommandFailed', 'Could not run the plugin command.')
            )
          })
          return
        }
      }

      const deferredActions =
        input.key !== 'Dead' ? DEFERRED_APP_ACTIONS_WITH_PLUGINS : DEFERRED_APP_ACTIONS_NO_PLUGINS
      if (
        dispatchLazyAppActions(deferredActions, matchAppShortcut, () =>
          createAppCommandHandlers(state, input, context)
        )
      ) {
        return
      }

      // Keep one configurable action for the focused browser and review notes.
      if (rightSidebarRevealable && matchAppShortcut('sourceControl.sendReviewNotes')) {
        if (isEditableKeyboardTarget(input.target)) {
          return
        }
        const browserResult = requestBrowserAnnotationSendMenu(input)
        if (browserResult === 'empty' || (input.browserPageId && browserResult !== 'opened')) {
          return
        }
        if (browserResult === 'opened' || actions.openDiffNotesSendMenuForActiveWorktree()) {
          input.preventDefault()
          notifyCapture('sourceControl.sendReviewNotes')
        }
      }
    }

    const onSecondaryWindowKeyDown = (e: KeyboardEvent): void =>
      routeSecondaryWindowShortcut?.(e, doubleTapReader.readKeyDown(e), shortcutStateRef.current)
    const onKeyDown = (e: KeyboardEvent & { doubleTapModifier?: PhysicalModifierToken }): void => {
      const detected = doubleTapReader.readKeyDown(e)
      if (e.repeat) {
        return
      }
      if (detected || e.doubleTapModifier) {
        // No key/modifier flags: synthetic input matches only DoubleTap bindings.
        dispatchShortcutInput({
          isComposing: e.isComposing,
          altGraph: e.getModifierState('AltGraph'),
          doubleTapModifier: detected?.modifier ?? e.doubleTapModifier,
          target: e.target,
          defaultPrevented: e.defaultPrevented,
          preventDefault: () => e.preventDefault()
        })
        return
      }
      dispatchShortcutInput({
        browserPageId:
          'browserPageId' in e && typeof e.browserPageId === 'string' ? e.browserPageId : undefined,
        isComposing: e.isComposing,
        altGraph: e.getModifierState('AltGraph'),
        key: e.key,
        code: e.code,
        altKey: e.altKey,
        metaKey: e.metaKey,
        ctrlKey: e.ctrlKey,
        shiftKey: e.shiftKey,
        target: e.target,
        defaultPrevented: e.defaultPrevented,
        preventDefault: () => e.preventDefault()
      })
    }

    // Blur must disarm an unfinished gesture.
    const onBlur = (): void => doubleTapReader.reset()

    if (routeSecondaryWindowShortcut) {
      addAppKeyListener('keydown', onSecondaryWindowKeyDown, { first: true })
    }
    addAppKeyListener('keydown', onKeyDown)
    addAppKeyListener('keyup', doubleTapReader.readKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      unregisterAppCommandDispatcher()
      removeAppKeyListener('keydown', onSecondaryWindowKeyDown)
      removeAppKeyListener('keydown', onKeyDown)
      removeAppKeyListener('keyup', doubleTapReader.readKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [])
}
