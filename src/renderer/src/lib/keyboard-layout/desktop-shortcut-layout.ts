import { setMacShortcutLayout } from '../../../../shared/keybindings/mac-shortcut-layout'

const unsubscribe = window.api.app.onMacShortcutLayout?.(setMacShortcutLayout)
if (unsubscribe) {
  import.meta.hot?.dispose(unsubscribe)
}
