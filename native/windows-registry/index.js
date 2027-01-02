'use strict'

const REQUIRED_CONTRACT_VERSION = 2
const STALE_ADDON_ERROR_CODE = 'ERR_ORCA_STALE_NATIVE_ADDON'

function assertAddonContract(loaded) {
  if (
    typeof loaded?.getKey !== 'function' ||
    loaded?.contractVersion !== REQUIRED_CONTRACT_VERSION
  ) {
    const actual = loaded && typeof loaded === 'object' ? loaded.contractVersion : undefined
    const error = new Error(
      `Stale @orca/windows-registry native addon (contractVersion=${String(actual)}, expected ${REQUIRED_CONTRACT_VERSION}): ` +
        'older builds return null for unreadable keys and fail open for managed policy. ' +
        'Rebuild @orca/windows-registry.'
    )
    error.code = STALE_ADDON_ERROR_CODE
    throw error
  }
  return loaded
}

// Load lazily because non-Windows installs have no addon, including during test collection.
let addon = null
function getAddon() {
  if (!addon) {
    addon = assertAddonContract(require('./build/Release/orca_windows_registry.node'))
  }
  return addon
}

const HK = {
  CR: 0x80000000,
  CU: 0x80000001,
  LM: 0x80000002,
  U: 0x80000003,
  PD: 0x80000004,
  CC: 0x80000005,
  DD: 0x80000006
}

function getRegistryKey(root, path) {
  const values = getAddon().getKey(root, path)
  if (!values) {
    return null
  }
  // Null-prototype: a value literally named __proto__ would otherwise reassign the prototype
  // instead of becoming an entry, and silently break the keyed-value contract.
  const byName = Object.create(null)
  for (const value of values) {
    byName[value.name] = value
  }
  return byName
}

/** Null when Windows gives none, or when the binary predates it. */
function readLogonSid() {
  return getAddon().logonSid?.() ?? null
}

module.exports = {
  HK,
  REQUIRED_CONTRACT_VERSION,
  STALE_ADDON_ERROR_CODE,
  assertAddonContract,
  getRegistryKey,
  readLogonSid
}
