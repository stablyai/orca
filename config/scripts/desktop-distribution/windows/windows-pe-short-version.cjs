// Pin Windows PE FileVersion/ProductVersion to major.minor so Orca.exe and the NSIS uninstaller stay
// byte-identical across patch releases (and hit the SignPath signed PE cache), while app.asar,
// latest.yml, the outer installer, and Add/Remove Programs DisplayVersion keep the full version.

function deriveWindowsShortVersionMetadata(version) {
  if (typeof version !== 'string') {
    return {}
  }
  const match = /^(\d+)\.(\d+)(?:\.\d+)?(?:[-+].*)?$/.exec(version.trim())
  if (!match) {
    return {}
  }
  const [, major, minor] = match
  return {
    shortVersion: `${major}.${minor}.0`,
    shortVersionWindows: `${major}.${minor}.0.0`
  }
}

function buildElectronBuilderExtraMetadata({ versionOverride, packageVersion }) {
  const effectiveVersion = versionOverride || packageVersion
  return {
    ...(versionOverride ? { version: versionOverride } : {}),
    ...deriveWindowsShortVersionMetadata(effectiveVersion)
  }
}

module.exports = {
  buildElectronBuilderExtraMetadata,
  deriveWindowsShortVersionMetadata
}
