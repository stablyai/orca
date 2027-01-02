'use strict'

let addon = null
function getAddon() {
  addon ??= require('./build/Release/orca_windows_notifications.node')
  return addon
}

function getFocusAssistState() {
  return getAddon().getFocusAssistState()
}

function refreshPinnedIcon(shortcut, icon, mode = 'current') {
  return getAddon().refreshShortcutIcon(shortcut, icon, mode === 'previous', mode === 'reloadPin')
}

module.exports = {
  getFocusAssistState,
  refreshPinnedIcon,
  hasNativeExport: (name) => typeof getAddon()[name] === 'function'
}
