const { execFileSync } = require('node:child_process')
const { chmodSync, existsSync, renameSync, rmSync, statSync } = require('node:fs')
const { join } = require('node:path')

const LIPO_ARCH_BY_ELECTRON_ARCH = {
  arm64: 'arm64',
  x64: 'x86_64'
}

// Host-macOS (PLATFORM_MACOS) fat binaries inside single-arch macOS builds.
// Intentionally excludes serve-sim's PLATFORM_IOSSIMULATOR binaries (libSimCameraInjector.dylib,
// serve-sim-duo-hid, serve-sim-ax-settings) so Rosetta x86_64 iOS Simulators on Apple Silicon keep working.
const MACOS_HOST_FAT_RESOURCE_BINARIES = [
  join('..', 'MacOS', 'orca-notification-status'),
  join('..', 'MacOS', 'orca-keyboard-layout'),
  join('..', 'MacOS', 'orca-process-footprint'),
  join('..', 'MacOS', 'orca-socket-owner'),
  join('Orca Menu Bar.app', 'Contents', 'MacOS', 'orca-menu-bar'),
  join('Orca Computer Use.app', 'Contents', 'MacOS', 'orca-computer-use-macos'),
  join('node_modules', 'serve-sim', 'dist', 'native', 'serve-sim-native.node'),
  join('node_modules', 'serve-sim', 'dist', 'simduo', 'serve-sim-duo-render'),
  join('node_modules', 'serve-sim', 'dist', 'simcam', 'serve-sim-camera-helper')
]

/** Strip foreign host slices before signing the app and its helpers. */
function thinMacFatResourceBinaries(resourcesDir, arch) {
  const lipoArch = LIPO_ARCH_BY_ELECTRON_ARCH[arch]
  if (!lipoArch) {
    return { thinnedFiles: 0, savedBytes: 0 }
  }

  let thinnedFiles = 0
  let savedBytes = 0

  for (const relPath of MACOS_HOST_FAT_RESOURCE_BINARIES) {
    const filePath = join(resourcesDir, relPath)
    if (!existsSync(filePath)) {
      continue
    }
    const archs = execFileSync('/usr/bin/lipo', ['-archs', filePath], { encoding: 'utf8' })
      .trim()
      .split(/\s+/)
      .filter(Boolean)
    if (archs.length <= 1 || !archs.includes(lipoArch)) {
      continue
    }

    const before = statSync(filePath)
    const tmpPath = `${filePath}.thin.${process.pid}`
    try {
      execFileSync('/usr/bin/lipo', ['-thin', lipoArch, filePath, '-output', tmpPath])
      chmodSync(tmpPath, before.mode)
      const afterSize = statSync(tmpPath).size
      renameSync(tmpPath, filePath)
      thinnedFiles += 1
      savedBytes += Math.max(0, before.size - afterSize)
    } finally {
      rmSync(tmpPath, { force: true })
    }
  }

  if (thinnedFiles > 0) {
    console.log(
      `[thin-macos-fat-binaries] OK — thinned ${thinnedFiles} Mach-O binary(s) to ${lipoArch} (-${(savedBytes / (1024 * 1024)).toFixed(2)} MiB)`
    )
  }
  return { thinnedFiles, savedBytes }
}

module.exports = {
  MACOS_HOST_FAT_RESOURCE_BINARIES,
  thinMacFatResourceBinaries
}
