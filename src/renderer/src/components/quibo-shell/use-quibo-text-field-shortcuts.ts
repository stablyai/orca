import { useEffect, useEffectEvent } from 'react'
import { QUIBO_FACTORY_PLUGIN_KEY } from '@/components/factory-page/quibo-factory-view'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { textFieldClaimsActionKey } from '@/lib/keyboard/text-field-shortcut-policy'
import { isModalBackdropShown } from '@/lib/overlay-interaction/visible-overlay'
import { useRunnablePluginCommands } from '@/lib/plugins/commands/plugin-command-board-alias'
import { runPluginCommandFromKeybinding } from '@/lib/plugins/commands/plugin-command-execution'
import {
  findPluginCommandForKeybinding,
  globalShortcutTargetYields
} from '@/lib/plugins/commands/plugin-command-keybindings'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { selectFloatingWorkspaceShortcutsActive } from '@/store/slices/keybindings/floating-workspace-shortcuts-selector'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { mayRunFromTextField } from './quibo-text-field-shortcut'

const SETTINGS_WINDOW = '[data-testid="quibo-settings-window"]'

/** A dialog holds what was typed in it, and leaving its screen would drop that. Settings asks first. */
function dialogKeepsKeys(target: Element): boolean {
  return (
    isModalBackdropShown() &&
    !target.closest('[role="dialog"], [role="alertdialog"]')?.matches(SETTINGS_WINDOW)
  )
}

/** Runs Quibo's own shortcuts while a text field has the focus, where Orca holds every plugin's back. */
export function useQuiboTextFieldShortcuts(): void {
  const commands = useRunnablePluginCommands()
  const keybindings = useAppStoreKey('keybindings')

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const { target } = event
    // A key Orca handled is prevented, and one handled here is skipped by Orca for the same reason.
    if (
      event.defaultPrevented ||
      event.repeat ||
      !(target instanceof HTMLElement) ||
      !isMainWindow() ||
      !textFieldClaimsActionKey(event)
    ) {
      return
    }
    const platform = getShortcutPlatform()
    if (
      !mayRunFromTextField(event, platform, target.isContentEditable) ||
      target.closest('[data-shortcut-recorder-active]') ||
      dialogKeepsKeys(target)
    ) {
      return
    }
    const store = useAppStore.getState()
    const floatingShortcuts = selectFloatingWorkspaceShortcutsActive(store)
    const command = findPluginCommandForKeybinding(
      commands.filter(({ pluginKey }) => pluginKey === QUIBO_FACTORY_PLUGIN_KEY),
      event,
      platform,
      keybindings,
      Boolean(store.activeWorktreeId),
      { context: 'app' },
      floatingShortcuts
    )
    // Without a target only the floating workspace's own chords are left to yield to.
    if (
      !command ||
      globalShortcutTargetYields(
        {
          key: event.key,
          code: event.code,
          altKey: event.altKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          shiftKey: event.shiftKey,
          target: null
        },
        platform,
        keybindings,
        { context: 'app' },
        undefined,
        floatingShortcuts
      )
    ) {
      return
    }
    event.preventDefault()
    // An editor with its own meaning for the chord must not act too.
    event.stopPropagation()
    runPluginCommandFromKeybinding(command)
  })

  useEffect(() => {
    const listener = (event: KeyboardEvent): void => onKeyDown(event)
    addAppKeyListener('keydown', listener)
    return () => removeAppKeyListener('keydown', listener)
  }, [])
}
