import { useEffect, useLayoutEffect, useRef } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { canRevealRightSidebar } from '@/components/right-sidebar/visibility/right-sidebar-visibility'
import { getSelectedTextForFileSearch } from '../../lib/files/search/file-search-selection'
import { registerAppCommandDispatcher } from '@/lib/app-commands/app-command-dispatch'
import { useShortcutKeyFilter } from '@/lib/app-commands/global-bare-shortcut-keys'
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
import { keybindingMatchesAction } from '../../../../shared/keybindings/matching'
import type {
  KeybindingActionId,
  PhysicalModifierToken
} from '../../../../shared/keybindings/types'
import { PLUGIN_COMMAND_ALIAS_ACTION_IDS } from '../../../../shared/plugins/contributions/plugin-command-actions'
import {
  ModifierDoubleTapDetector,
  toModifierDoubleTapEvent
} from '../../../../shared/keybindings/modifier-double-tap-detector'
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
import { textInputOwnsComposition } from '../../../../shared/keybindings/text-input-shortcut-policy'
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
  const keybindings = useAppStore((s) => s.keybindings)
  const floatingWorkspaceShortcutsActive = useAppStore(selectFloatingWorkspaceShortcutsActive)
  const terminalShortcutPolicy = useAppStore((s) => s.settings?.terminalShortcutPolicy)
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
  const keyCanMatch = useShortcutKeyFilter(keybindings, pluginCommands, shortcutPlatform)
  // Mirror committed state before discrete key events; render-phase writes could leak discarded renders.
  useLayoutEffect(() => {
    shortcutStateRef.current = shortcutState
  })

  useEffect(() => {
    const doubleTapDetector = new ModifierDoubleTapDetector()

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
      // Other routed owners may run first; never act twice on prevented input.
      if (input.defaultPrevented || input.isComposing || input.key === 'Process') {
        return
      }
      // Why: plain typing is the hot path; skip the matchers and DOM walks when no binding can match.
      if (!keyCanMatch(input)) {
        return
      }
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
      const notifyTerminalCapture = (actionId: KeybindingActionId): void => {
        if (context !== 'terminal' || (terminalShortcutPolicy ?? 'orca-first') !== 'orca-first') {
          return
        }
        showTerminalShortcutCaptureNotification({
          actionId,
          platform: shortcutPlatform,
          keybindings
        })
      }

      const rightSidebarRevealable = canRevealRightSidebar({ activeView, creationLayoutActive })

      if (matchShortcut('sidebar.search.toggle') && rightSidebarRevealable) {
        // Find in Folder uses the selected folder as an include pattern.
        const includePattern = selectedExplorerFolderIncludeGlob(document.activeElement)
        if (includePattern !== null && activeWorktreeId) {
          input.preventDefault()
          notifyTerminalCapture('sidebar.search.toggle')
          runBuiltInOrReplacement('sidebar.search.toggle', () =>
            actions.showRightSidebarSearch({ includePattern })
          )
          return
        }

        const selectedText = getSelectedTextForFileSearch()
        if (selectedText) {
          input.preventDefault()
          notifyTerminalCapture('sidebar.search.toggle')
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

      let handlers: ReturnType<typeof createAppCommandHandlers> | undefined
      const runMatchingCommand = (actionId: KeybindingActionId): boolean => {
        if (!matchAppShortcut(actionId)) {
          return false
        }
        handlers ??= createAppCommandHandlers(state, input, context)
        return handlers.get(actionId)?.() ?? false
      }
      if (runMatchingCommand('sidebar.childWorkspaces.toggle')) {
        return
      }
      if (input.key !== 'Dead' && runMatchingCommand('view.plugins')) {
        return
      }
      for (const actionId of PLUGIN_COMMAND_ALIAS_ACTION_IDS) {
        if (runMatchingCommand(actionId)) {
          return
        }
      }

      // Run this unbound alias after built-ins; claim it only when unsent review notes exist.
      if (rightSidebarRevealable && matchAppShortcut('sourceControl.sendReviewNotes')) {
        if (actions.openDiffNotesSendMenuForActiveWorktree()) {
          input.preventDefault()
          notifyTerminalCapture('sourceControl.sendReviewNotes')
        }
      }
    }

    const detectDoubleTap = (e: KeyboardEvent, type: 'keyDown' | 'keyUp') => {
      if (textInputOwnsComposition(e)) {
        doubleTapDetector.reset()
        return null
      }
      return doubleTapDetector.process(
        toModifierDoubleTapEvent({
          type,
          code: e.code,
          key: e.key,
          shift: e.shiftKey,
          control: e.ctrlKey,
          alt: e.altKey,
          meta: e.metaKey,
          isAutoRepeat: e.repeat
        }),
        Date.now()
      )
    }
    const onKeyDown = (e: KeyboardEvent & { doubleTapModifier?: PhysicalModifierToken }): void => {
      const detected = detectDoubleTap(e, 'keyDown')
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

    const onKeyUp = (e: KeyboardEvent): void => {
      detectDoubleTap(e, 'keyUp')
    }

    // Blur must disarm an unfinished gesture.
    const onBlur = (): void => doubleTapDetector.reset()

    addAppKeyListener('keydown', onKeyDown)
    addAppKeyListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      unregisterAppCommandDispatcher()
      removeAppKeyListener('keydown', onKeyDown)
      removeAppKeyListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [keyCanMatch])
}
