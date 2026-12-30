const compatibilityContract = require('../../../../src/shared/remote-runtime/orcad-distribution/local-build-compatibility-contract.json')

// electron-builder spreads releaseInfo into every latest*.yml; the updater reads vendor.daemonProtocolVersion
// so it never moves an install onto an older daemon protocol. Packaging boots the daemon against this contract.
function createUpdateManifestReleaseInfo() {
  return { vendor: { daemonProtocolVersion: compatibilityContract.daemonProtocolVersion } }
}

module.exports = { createUpdateManifestReleaseInfo }
