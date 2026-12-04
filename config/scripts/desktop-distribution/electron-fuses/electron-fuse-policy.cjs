// The Electron fuses Orca ships. Packaging flips them and fails when a binary does not carry them.
const { execFileSync } = require('node:child_process')
const { existsSync, readFileSync } = require('node:fs')
const { join } = require('node:path')

const FUSE_SENTINEL = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX')
const FUSE_WIRE_VERSION = 1
const FUSE_STATE_NAMES = new Map([
  [0x30, 'Disabled'],
  [0x31, 'Enabled'],
  [0x72, 'Removed']
])
// Wire positions, as @electron/fuses FuseV1Options numbers them.
const FUSE_NAMES = [
  'RunAsNode',
  'EnableCookieEncryption',
  'EnableNodeOptionsEnvironmentVariable',
  'EnableNodeCliInspectArguments',
  'EnableEmbeddedAsarIntegrityValidation',
  'OnlyLoadAppFromAsar',
  'LoadBrowserProcessSpecificV8Snapshot',
  'GrantFileProtocolExtraPrivileges'
]
const ORCA_ELECTRON_FUSES = [
  // The `orca` CLI and plugin workers run Orca's binary with ELECTRON_RUN_AS_NODE.
  { index: 0, enabled: true },
  // NODE_OPTIONS stays on: with it off, Electron also drops NODE_EXTRA_CA_CERTS from Orca and every
  // process it starts, so agents behind a corporate TLS proxy fail. Close it together with RunAsNode.
  { index: 2, enabled: true },
  // Another program could otherwise attach a debugger to Orca, at launch or through SIGUSR1.
  { index: 3, enabled: false },
  // macOS and Windows check app.asar against the hash builder writes; Linux ignores this fuse.
  { index: 4, enabled: true },
  { index: 5, enabled: true }
]

/** The config electron-builder's `addElectronFuses` takes; unlisted fuses keep Electron's default. */
function electronFuseFlipConfig() {
  return {
    version: String(FUSE_WIRE_VERSION),
    ...Object.fromEntries(ORCA_ELECTRON_FUSES.map(({ index, enabled }) => [index, enabled]))
  }
}

/** Every fuse wire in `binary`; a universal macOS binary carries one per slice. */
function readElectronFuseWires(binary) {
  const wires = []
  let sentinel = binary.indexOf(FUSE_SENTINEL)
  while (sentinel !== -1) {
    const wire = sentinel + FUSE_SENTINEL.length
    const length = binary[wire + 1] ?? 0
    wires.push({
      version: binary[wire],
      states: [...binary.subarray(wire + 2, wire + 2 + length)]
    })
    sentinel = binary.indexOf(FUSE_SENTINEL, wire)
  }
  return wires
}

function fuseName(index) {
  return FUSE_NAMES[index] ?? `fuse ${index}`
}

function fuseStateName(state) {
  return FUSE_STATE_NAMES.get(state) ?? `unknown (${state})`
}

function electronFuseProblems(binary) {
  const wires = readElectronFuseWires(binary)
  if (wires.length === 0) {
    return ['no Electron fuse wire found']
  }
  return wires.flatMap(({ version, states }, slice) => {
    const where = wires.length > 1 ? `slice ${slice}: ` : ''
    if (version !== FUSE_WIRE_VERSION) {
      return [`${where}fuse wire version is ${version}, expected ${FUSE_WIRE_VERSION}`]
    }
    return ORCA_ELECTRON_FUSES.flatMap(({ index, enabled }) => {
      const expected = enabled ? 'Enabled' : 'Disabled'
      const actual = index < states.length ? fuseStateName(states[index]) : 'missing'
      return actual === expected
        ? []
        : [`${where}${fuseName(index)} is ${actual}, expected ${expected}`]
    })
  })
}

/** The file holding the fuse wire for a packaged `.app`, `.exe` or Linux executable. */
function electronFuseFile(packagedPath) {
  return packagedPath.endsWith('.app')
    ? join(
        packagedPath,
        'Contents',
        'Frameworks',
        'Electron Framework.framework',
        'Electron Framework'
      )
    : packagedPath
}

// With the integrity fuse on, Electron aborts at launch when builder's asar hash is missing.
function asarIntegrityProblems(packagedPath) {
  if (packagedPath.endsWith('.app')) {
    const infoPlist = readFileSync(join(packagedPath, 'Contents', 'Info.plist'))
    return infoPlist.includes('ElectronAsarIntegrity')
      ? []
      : ['Info.plist has no ElectronAsarIntegrity entry']
  }
  if (packagedPath.toLowerCase().endsWith('.exe')) {
    return readFileSync(packagedPath).includes('.asar","alg":"SHA256","value":"')
      ? []
      : ['the executable has no ElectronAsar integrity resource']
  }
  return []
}

/** Problems that would let a packaged app ship without Orca's fuses, or fail to launch with them. */
function packagedElectronFuseProblems(packagedPath) {
  const fuseFile = electronFuseFile(packagedPath)
  if (!existsSync(fuseFile)) {
    return [`missing ${fuseFile}`]
  }
  return [...electronFuseProblems(readFileSync(fuseFile)), ...asarIntegrityProblems(packagedPath)]
}

function describeElectronFuses(packagedPath) {
  const wires = readElectronFuseWires(readFileSync(electronFuseFile(packagedPath)))
  return wires.flatMap(({ version, states }, slice) => [
    `fuse wire v${version}${wires.length > 1 ? ` (slice ${slice})` : ''}`,
    ...states.map((state, index) => `  ${fuseName(index)}: ${fuseStateName(state)}`)
  ])
}

function packagedElectronPath(context) {
  const { appOutDir, electronPlatformName, packager } = context
  switch (electronPlatformName) {
    case 'darwin':
      return join(appOutDir, `${packager.appInfo.productFilename}.app`)
    case 'win32':
      return join(appOutDir, `${packager.appInfo.productFilename}.exe`)
    case 'linux':
      return join(appOutDir, packager.executableName)
    default:
      throw new Error(`No Electron fuse policy for platform ${electronPlatformName}`)
  }
}

/** afterPack: flips the fuses before signing, then fails the build unless the binary carries them. */
async function applyElectronFuses(context) {
  const packagedPath = packagedElectronPath(context)
  await context.packager.addElectronFuses(context, electronFuseFlipConfig())
  if (context.electronPlatformName === 'darwin') {
    // The flip breaks the framework's ad hoc signature and arm64 kills it, but identity-less
    // builds skip signing. Release signing replaces this signature.
    execFileSync(
      'codesign',
      [
        '--force',
        '--sign',
        '-',
        join(packagedPath, 'Contents', 'Frameworks', 'Electron Framework.framework')
      ],
      { stdio: 'inherit' }
    )
  }
  const problems = packagedElectronFuseProblems(packagedPath)
  if (problems.length > 0) {
    throw new Error(`[electron-fuses] ${packagedPath}: ${problems.join('; ')}`)
  }
  console.log(`[electron-fuses] ${packagedPath}\n${describeElectronFuses(packagedPath).join('\n')}`)
}

module.exports = {
  applyElectronFuses,
  describeElectronFuses,
  electronFuseFlipConfig,
  electronFuseProblems,
  packagedElectronFuseProblems,
  readElectronFuseWires
}
