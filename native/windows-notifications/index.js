'use strict'

let addon = null
function getAddon() {
  addon ??= require('./build/Release/orca_windows_notifications.node')
  return addon
}

function getFocusAssistState() {
  return getAddon().getFocusAssistState()
}

function isScreenReaderRunning() {
  const native = getAddon()
  return typeof native.isScreenReaderRunning === 'function' ? native.isScreenReaderRunning() : false
}

// Reads the binding this package resolved, so a build probe tests the binary the app loads.
function hasNativeExport(name) {
  return typeof getAddon()[name] === 'function'
}

module.exports = { getFocusAssistState, isScreenReaderRunning, hasNativeExport }
