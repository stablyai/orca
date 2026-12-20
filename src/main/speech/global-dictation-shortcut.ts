import { isShortcutManagedByDesktop } from '../../shared/global-shortcuts/desktop-managed-shortcuts'
import { getEffectiveKeybindingsForAction } from '../../shared/keybindings/effective'
import { translateMain } from '../i18n/main-i18n'
import type { KeybindingService } from '../keybindings/keybinding-service'
import type { Store } from '../persistence/loading-store/store'

type Deps = {
  store: Pick<Store, 'getSettings' | 'onSettingsChanged'>
  keybindings: Pick<KeybindingService, 'getSnapshot'> | undefined
}

/** Hands the dictation shortcut to the desktop while its setting is on; returns the stop for quit. */
export function startGlobalDictationShortcut({ store, keybindings }: Deps): () => void {
  let unregister: (() => void) | null = null
  let loading = false
  const managed = (): boolean =>
    isShortcutManagedByDesktop('voice.dictation', store.getSettings(), process.platform)

  const refresh = (): void => {
    if (!managed()) {
      unregister?.()
      unregister = null
      return
    }
    if (unregister || loading) {
      return
    }
    loading = true
    // The portal client loads only once the setting is on.
    void import('../global-shortcuts/global-shortcut-service')
      .then(({ registerGlobalShortcut }) => {
        loading = false
        if (unregister || !managed()) {
          return
        }
        unregister = registerGlobalShortcut({
          actionId: 'voice.dictation',
          description: translateMain('globalShortcuts.dictation', 'Orca: Dictation'),
          binding: getEffectiveKeybindingsForAction(
            'voice.dictation',
            'linux',
            keybindings?.getSnapshot().overrides
          )[0]
        })
      })
      .catch((error: unknown) => {
        loading = false
        console.warn('[speech] Could not load the global shortcut service:', error)
      })
  }

  const stopSettings = store.onSettingsChanged((updates) => {
    if ('voice' in updates) {
      refresh()
    }
  })
  refresh()
  return () => {
    stopSettings()
    unregister?.()
  }
}
