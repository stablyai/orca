'use strict'

const { existsSync, readFileSync } = require('node:fs')
const { dirname, join, resolve } = require('node:path')
const { PE_MACHINE, describePeMachine, readPeMachine } = require('./windows-pe-machine.cjs')

// Both markers must exist in the compiled binary: the fail-closed open error text (#55244) and
// the N-API contractVersion export checked by index.js at runtime.
const FAIL_CLOSED_ERROR_MARKER_TEXT = 'RegOpenKeyExW failed with status '
const FAIL_CLOSED_ERROR_MARKER = Buffer.from(FAIL_CLOSED_ERROR_MARKER_TEXT)
const CONTRACT_VERSION_EXPORT_MARKER_TEXT = 'contractVersion'
const CONTRACT_VERSION_EXPORT_MARKER = Buffer.from(CONTRACT_VERSION_EXPORT_MARKER_TEXT)

// electron-builder's Arch enum values for the Windows slices Orca packages.
const ARCH_BY_ELECTRON_BUILDER_ENUM = { 1: 'x64', 3: 'arm64' }

function windowsRegistryAddonPath(packageDir) {
  return join(packageDir, 'build', 'Release', 'orca_windows_registry.node')
}

function assertWindowsRegistryAddonBinary({
  packageDir,
  addonPath = windowsRegistryAddonPath(packageDir),
  platform = process.platform,
  arch
}) {
  if (platform !== 'win32') {
    return
  }
  let binary
  try {
    binary = readFileSync(addonPath)
  } catch (error) {
    throw new Error(
      `Cannot read @orca/windows-registry native addon at ${addonPath}: ${error.message}. ` +
        'Refusing to accept an unreadable binary because managed policy depends on its fail-closed contract.'
    )
  }
  if (arch !== undefined && PE_MACHINE[arch] !== undefined) {
    const machine = readPeMachine(addonPath)
    if (machine !== PE_MACHINE[arch]) {
      throw new Error(
        `@orca/windows-registry addon at ${addonPath} is ${describePeMachine(machine)}, ` +
          `expected win32-${arch} (0x${PE_MACHINE[arch].toString(16)}). Rebuild @orca/windows-registry.`
      )
    }
  }
  const missingMarkers = []
  if (!binary.includes(FAIL_CLOSED_ERROR_MARKER)) {
    missingMarkers.push(FAIL_CLOSED_ERROR_MARKER_TEXT)
  }
  if (!binary.includes(CONTRACT_VERSION_EXPORT_MARKER)) {
    missingMarkers.push(CONTRACT_VERSION_EXPORT_MARKER_TEXT)
  }
  if (missingMarkers.length > 0) {
    throw new Error(
      `stale build at ${addonPath} lacks the fail-closed error contract (missing ${missingMarkers
        .map((marker) => JSON.stringify(marker))
        .join(
          ', '
        )}); older builds return null for unreadable keys and fail open for managed policy. ` +
        'Rebuild @orca/windows-registry.'
    )
  }
}

function probeWindowsRegistryModule(req, moduleName = '@orca/windows-registry') {
  const registry = req(moduleName)
  // Why: the package defers loading its .node addon until the first registry call.
  registry.getRegistryKey(registry.HK.CU, 'Environment')
  assertWindowsRegistryAddonBinary({
    packageDir: dirname(req.resolve(`${moduleName}/package.json`))
  })
}

function assertRebuiltWindowsRegistryAddon(
  projectDir,
  rebuildPlatform,
  rebuildArch,
  modulesToRebuild
) {
  if (
    rebuildPlatform !== 'win32' ||
    !modulesToRebuild.includes('@orca/windows-registry') ||
    !existsSync(join(projectDir, 'node_modules', '@orca', 'windows-registry', 'package.json'))
  ) {
    return
  }
  assertWindowsRegistryAddonBinary({
    packageDir: resolve(projectDir, 'node_modules', '@orca', 'windows-registry'),
    platform: rebuildPlatform,
    arch: rebuildArch
  })
}

function assertPackagedWindowsRegistryAddon(resourcesDir, electronBuilderArch) {
  const arch = ARCH_BY_ELECTRON_BUILDER_ENUM[electronBuilderArch]
  if (arch === undefined) {
    throw new Error(
      `Packaged @orca/windows-registry check received unsupported electron-builder arch ${String(electronBuilderArch)}`
    )
  }
  assertWindowsRegistryAddonBinary({
    packageDir: join(resourcesDir, 'node_modules', '@orca', 'windows-registry'),
    platform: 'win32',
    arch
  })
}

module.exports = {
  CONTRACT_VERSION_EXPORT_MARKER,
  CONTRACT_VERSION_EXPORT_MARKER_TEXT,
  FAIL_CLOSED_ERROR_MARKER,
  FAIL_CLOSED_ERROR_MARKER_TEXT,
  assertPackagedWindowsRegistryAddon,
  assertRebuiltWindowsRegistryAddon,
  assertWindowsRegistryAddonBinary,
  probeWindowsRegistryModule,
  windowsRegistryAddonPath
}
