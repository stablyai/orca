import { selectFloatingWorkspaceShortcutsActive } from '@/store/slices/keybindings/floating-workspace-shortcuts-selector'
import { useCallback, useEffect, useRef } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { isTerminalPaneCloseChord } from '@/components/terminal-pane/input/keyboard/terminal-shortcut-policy'
import { ensureClientCreationActionAllowed } from '@/lib/workspace/creation/surface-policy/client-creation-action-error'
import {
  isFloatingWorkspacePanelShortcutTarget,
  matchFloatingWorkspacePanelOwnedAction,
  matchFloatingWorkspacePanelShortcut
} from '@/lib/keyboard/floating-workspace-shortcut-policy'
import { isFloatingWorkspaceTerminalInputTarget } from '@/store/workspaces/floating/floating-workspace-terminal-actions'
import { activateTabNumberShortcut } from '@/lib/keyboard/tab-number-shortcuts'
import { dispatchWorkspaceTabCommand } from '@/lib/workspace/tabs/workspace-tab-commands'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { textFieldClaimsActionKey } from '@/lib/keyboard/text-field-shortcut-policy'
import { textInputOwnsComposition } from '../../../../../shared/keybindings/text-input-shortcut-policy'
import { appStoreActions } from '@/store/actions'
import { requestTerminalTabRename } from '@/lib/workspace/tabs/terminal-tab-rename-request'
import { resolveTerminalAgentTabShortcut } from '@/components/terminal/keyboard-shortcuts/terminal-agent-tab-shortcut'
import { launchFloatingWorkspaceAgentShortcut } from '@/components/terminal/keyboard-shortcuts/agent-tab-shortcut-launch'
import { useAppStore } from '@/store/index'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import type {
  KeybindingContext,
  KeybindingMatchOptions
} from '../../../../../shared/keybindings/types'
import type {
  FloatingPanelShortcutInput,
  FloatingPanelShortcutResolution,
  FloatingShortcutOutcome
} from '../state/floating-terminal-panel-types'
import { floatingTerminalCreateActions } from '../workspace/use-floating-terminal-create-actions'
import type { TabContentType } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { FloatingTerminalPanelLocalState } from '../state/use-floating-terminal-panel-local-state'
import type { FloatingTerminalPanelMaximize } from '../geometry/use-floating-terminal-panel-maximize'

type FloatingTerminalPanelShortcutsInput = Pick<FloatingTerminalPanelLocalState, 'panelRef'> &
  FloatingTerminalPanelMaximize & {
    activeTabId: string | null
    activeTabContentType: TabContentType | null
    open: boolean
    onOpenChange: (open: boolean) => void
  }

const closeFocusedFloatingTab = (): boolean =>
  dispatchWorkspaceTabCommand({ type: 'close', worktreeId: FLOATING_TERMINAL_WORKTREE_ID })

export function useFloatingTerminalPanelShortcuts({
  activeTabId,
  activeTabContentType,
  panelRef,
  toggleMaximized,
  open,
  onOpenChange
}: FloatingTerminalPanelShortcutsInput) {
  const resolveFloatingPanelShortcut = useCallback(
    (input: FloatingPanelShortcutInput): FloatingPanelShortcutResolution | null => {
      const state = useAppStore.getState()
      const platform = getShortcutPlatform()
      const terminalShortcutPolicy = state.settings?.terminalShortcutPolicy
      const isFloatingTerminalInput = isFloatingWorkspaceTerminalInputTarget(input.target)
      const context: KeybindingContext = input.doubleTapModifier
        ? 'app'
        : isFloatingTerminalInput
          ? 'terminal'
          : 'app'
      const matchOptions: KeybindingMatchOptions = { context, terminalShortcutPolicy }
      const floatingChromeMatchOptions: KeybindingMatchOptions =
        isFloatingTerminalInput && terminalShortcutPolicy === 'terminal-first'
          ? { context: 'app', terminalShortcutPolicy }
          : matchOptions
      const ownedAction = matchFloatingWorkspacePanelOwnedAction(
        input,
        platform,
        state.keybindings,
        matchOptions
      )
      if (ownedAction !== null && ownedAction !== 'tab.close') {
        return { kind: 'create', action: ownedAction }
      }
      const focusedFloatingTerminal = isFloatingTerminalInput && activeTabContentType === 'terminal'
      if (
        ownedAction === 'tab.close' ||
        (focusedFloatingTerminal &&
          isTerminalPaneCloseChord(input, platform, state.keybindings, matchOptions, matchOptions))
      ) {
        return { kind: 'close', focusedFloatingTerminal }
      }
      const agentShortcut = resolveTerminalAgentTabShortcut({
        activeWorktreeId: FLOATING_TERMINAL_WORKTREE_ID,
        keybindings: state.keybindings,
        matchShortcut: (actionId) =>
          keybindingMatchesAction(actionId, input, platform, state.keybindings, matchOptions)
      })
      if (agentShortcut.actionId) {
        return { kind: 'agent', shortcut: agentShortcut }
      }
      const panelShortcut = matchFloatingWorkspacePanelShortcut(
        input,
        platform,
        state.keybindings,
        matchOptions,
        floatingChromeMatchOptions,
        { floatingWorkspaceShortcutsActive: selectFloatingWorkspaceShortcutsActive(state) }
      )
      if (panelShortcut === null) {
        return null
      }
      return panelShortcut.kind === 'index'
        ? { kind: 'index', index: panelShortcut.index }
        : { kind: 'chrome', action: panelShortcut.action }
    },
    [activeTabContentType]
  )

  const applyFloatingPanelShortcut = useCallback(
    (
      resolution: FloatingPanelShortcutResolution,
      input: FloatingPanelShortcutInput,
      consume: () => void
    ): FloatingShortcutOutcome => {
      if (resolution.kind === 'create') {
        consume()
        if (resolution.action === 'tab.newTerminal') {
          floatingTerminalCreateActions.createFloatingTerminalTab()
        } else if (resolution.action === 'tab.newBrowser') {
          if (
            !ensureClientCreationActionAllowed(FLOATING_TERMINAL_WORKTREE_ID, 'managed-browser')
          ) {
            return 'handled'
          }
          floatingTerminalCreateActions.createFloatingBrowserTab()
        } else if (resolution.action === 'tab.newMarkdown') {
          floatingTerminalCreateActions.createFloatingMarkdownTab()
        } else {
          floatingTerminalCreateActions.openFloatingMarkdownTab()
        }
        return 'handled'
      }
      if (resolution.kind === 'close') {
        if (resolution.focusedFloatingTerminal) {
          if (input.doubleTapModifier) {
            consume()
            closeFocusedFloatingTab()
            return 'handled'
          }
          return 'deferred'
        }
        consume()
        if (!closeFocusedFloatingTab()) {
          onOpenChange(false)
        }
        return 'handled'
      }
      if (resolution.kind === 'agent') {
        consume()
        launchFloatingWorkspaceAgentShortcut(resolution.shortcut)
        return 'handled'
      }
      if (resolution.kind === 'index') {
        consume()
        activateTabNumberShortcut(resolution.index, FLOATING_TERMINAL_WORKTREE_ID)
        return 'handled'
      }
      if (resolution.action === 'tab.rename') {
        if (!activeTabId) {
          return 'unmatched'
        }
        consume()
        requestTerminalTabRename(activeTabId)
        return 'handled'
      }
      if (resolution.action === 'tabGroup.toggleMaximize') {
        const store = useAppStore.getState()
        if (
          textInputOwnsComposition(input) ||
          textFieldClaimsActionKey(input, 'tabGroup.toggleMaximize') ||
          store.layoutByWorktree[FLOATING_TERMINAL_WORKTREE_ID]?.type !== 'split'
        ) {
          return 'unmatched'
        }
        consume()
        appStoreActions.toggleTabGroupMaximize(FLOATING_TERMINAL_WORKTREE_ID)
        return 'handled'
      }
      consume()
      if (resolution.action === 'floatingWorkspace.maximize') {
        toggleMaximized()
      } else {
        onOpenChange(false)
      }
      return 'handled'
    },
    [activeTabId, onOpenChange, toggleMaximized]
  )

  const handleFloatingPanelShortcutAction = useCallback(
    (input: FloatingPanelShortcutInput, consume: () => void): FloatingShortcutOutcome => {
      const resolution = resolveFloatingPanelShortcut(input)
      return resolution === null
        ? 'unmatched'
        : applyFloatingPanelShortcut(resolution, input, consume)
    },
    [applyFloatingPanelShortcut, resolveFloatingPanelShortcut]
  )

  const floatingShortcutListenersRef = useRef({ handleFloatingPanelShortcutAction })
  useEffect(() => {
    floatingShortcutListenersRef.current = { handleFloatingPanelShortcutAction }
  }, [handleFloatingPanelShortcutAction])

  const handleShortcutSurfaceKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (!open || event.defaultPrevented || event.repeat) {
        return
      }
      if (!isFloatingWorkspacePanelShortcutTarget(event.target, panelRef.current)) {
        return
      }
      const nativeEvent = event.nativeEvent
      const resolution = resolveFloatingPanelShortcut(nativeEvent)
      if (resolution === null) {
        return
      }
      applyFloatingPanelShortcut(resolution, nativeEvent, () => event.preventDefault())
    },
    [applyFloatingPanelShortcut, open, panelRef, resolveFloatingPanelShortcut]
  )

  return { floatingShortcutListenersRef, handleShortcutSurfaceKeyDown }
}

export type FloatingTerminalPanelShortcuts = ReturnType<typeof useFloatingTerminalPanelShortcuts>
