'use strict'

const { readFileSync } = require('node:fs')
const { join } = require('node:path')

// Only an addon built with the fail-closed open path carries this error text. An older build still
// loads and returns null for a key it may not read, so managed policy would treat it as unmanaged.
const FAIL_CLOSED_ERROR_TEXT = 'RegOpenKeyExW failed with status '

function assertWindowsRegistryFailsClosed({ packageDir, platform = process.platform }) {
  if (platform !== 'win32') {
    return
  }
  const addonPath = join(packageDir, 'build', 'Release', 'orca_windows_registry.node')
  if (readFileSync(addonPath).includes(FAIL_CLOSED_ERROR_TEXT)) {
    return
  }
  throw new Error(
    `stale build at ${addonPath} returns null for unreadable keys instead of failing closed; rebuild it`
  )
}

module.exports = { assertWindowsRegistryFailsClosed, FAIL_CLOSED_ERROR_TEXT }
