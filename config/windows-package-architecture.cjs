const WINDOWS_ARM64_BUILD_ENV = 'ORCA_WINDOWS_ARM64_BUILD'

function isWindowsArm64Build(env = process.env) {
  return env[WINDOWS_ARM64_BUILD_ENV] === '1'
}

function validateWindowsPackageArchitecture(platform, architecture, env = process.env) {
  if (platform !== 'win32') {
    return
  }
  const expectsArm64 = architecture === 'arm64'
  if (isWindowsArm64Build(env) !== expectsArm64) {
    throw new Error(
      `${WINDOWS_ARM64_BUILD_ENV} must be ${expectsArm64 ? '1' : 'unset'} ` +
        `for a Windows ${architecture} package`
    )
  }
}

function getWindowsInstallerArtifactName(env = process.env) {
  return isWindowsArm64Build(env) ? 'orca-windows-setup-arm64.${ext}' : 'orca-windows-setup.${ext}'
}

// Why: electron-updater reads latest.yml on every Windows arch; arm64 installs need their own manifest.
function getWindowsUpdateChannelPublishOptions(env = process.env) {
  return isWindowsArm64Build(env) ? { channel: 'latest-arm64' } : {}
}

// Why: 7-Zip 24 auto-applies its ARM64 filter to any arm64 PE/ELF/Mach-O .exe/.dll/.so/.dylib,
// which NSIS 3.0.4.1's nsis7z silently skips; both x64 and arm64 installers ship arm64 binaries.
function applyWindowsInstallerArchiveFilter(env = process.env) {
  if (!env.ELECTRON_BUILDER_7Z_FILTER) {
    env.ELECTRON_BUILDER_7Z_FILTER = 'BCJ2'
  }
}

module.exports = {
  WINDOWS_ARM64_BUILD_ENV,
  applyWindowsInstallerArchiveFilter,
  getWindowsInstallerArtifactName,
  getWindowsUpdateChannelPublishOptions,
  isWindowsArm64Build,
  validateWindowsPackageArchitecture
}
