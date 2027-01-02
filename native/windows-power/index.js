'use strict'

// Load lazily because non-Windows installs have no addon, including during test collection.
let addon = null
function getAddon() {
  addon ??= require('./build/Release/orca_windows_power.node')
  return addon
}

module.exports = {
  POWER_REQUEST_SYSTEM: 1,
  POWER_REQUEST_DISPLAY: 2,
  POWER_REQUEST_EXECUTION: 4,
  acquirePowerRequest: (reason, types) => getAddon().acquirePowerRequest(reason, types),
  releasePowerRequest: (request) => getAddon().releasePowerRequest(request),
  isModernStandbyCapable: () => getAddon().isModernStandbyCapable(),
  // Stale builds predating the exports no-op, matching a failed opt-out.
  optOutOfPowerThrottling: () => {
    const addon = getAddon()
    return typeof addon.optOutOfPowerThrottling === 'function'
      ? addon.optOutOfPowerThrottling()
      : { throttlingDisabled: false, priorityRaised: false }
  },
  optOutOfPowerThrottlingForProcess: (pid) => {
    const addon = getAddon()
    return typeof addon.optOutOfPowerThrottlingForProcess === 'function'
      ? addon.optOutOfPowerThrottlingForProcess(pid)
      : { throttlingDisabled: false, priorityRaised: false }
  },
  // Reads the binding this package resolved, so a build probe tests the binary the app loads.
  hasNativeExport: (name) => typeof getAddon()[name] === 'function'
}
