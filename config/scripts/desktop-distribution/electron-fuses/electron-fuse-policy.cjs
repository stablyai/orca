// The Electron fuses Orca ships. Packaging flips them and fails when a binary does not carry them.
const { execFileSync } = require('node:child_process')
const { existsSync, readFileSync, rmSync } = require('node:fs')
const { createRequire } = require('node:module')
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
// Temporary while on SignPath quota: Windows builds leave builder's asar hash out of Orca.exe so it
// stays byte-identical across patch releases and hits the signed PE cache. Turn it back on, with its
// fuse and check, once Windows signing moves to Azure Artifact Signing.
const WINDOWS_ASAR_INTEGRITY = false
const ASAR_INTEGRITY_FUSE = 4
const ORCA_ELECTRON_FUSES = [
  // The `orca` CLI and plugin workers run Orca's binary with ELECTRON_RUN_AS_NODE.
  { index: 0, enabled: true },
  // NODE_OPTIONS stays on: with it off, Electron also drops NODE_EXTRA_CA_CERTS from Orca and every
  // process it starts, so agents behind a corporate TLS proxy fail. Close it together with RunAsNode.
  { index: 2, enabled: true },
  // Another program could otherwise attach a debugger to Orca, at launch or through SIGUSR1.
  { index: 3, enabled: false },
  // macOS checks app.asar against the hash builder writes, Windows per WINDOWS_ASAR_INTEGRITY;
  // Linux ignores this fuse.
  { index: ASAR_INTEGRITY_FUSE, enabled: true },
  { index: 5, enabled: true }
]

/** The fuses Orca ships on `platform` ('darwin', 'win32' or 'linux'). */
function orcaElectronFuses(platform) {
  // Electron aborts at launch when this fuse is on and the exe carries no asar hash.
  return ORCA_ELECTRON_FUSES.map((fuse) =>
    fuse.index === ASAR_INTEGRITY_FUSE && platform === 'win32'
      ? { ...fuse, enabled: WINDOWS_ASAR_INTEGRITY }
      : fuse
  )
}

/** The config electron-builder's `addElectronFuses` takes; unlisted fuses keep Electron's default. */
function electronFuseFlipConfig(platform) {
  return {
    version: String(FUSE_WIRE_VERSION),
    ...Object.fromEntries(orcaElectronFuses(platform).map(({ index, enabled }) => [index, enabled]))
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

function electronFuseProblems(binary, platform) {
  const wires = readElectronFuseWires(binary)
  if (wires.length === 0) {
    return ['no Electron fuse wire found']
  }
  return wires.flatMap(({ version, states }, slice) => {
    const where = wires.length > 1 ? `slice ${slice}: ` : ''
    if (version !== FUSE_WIRE_VERSION) {
      return [`${where}fuse wire version is ${version}, expected ${FUSE_WIRE_VERSION}`]
    }
    return orcaElectronFuses(platform).flatMap(({ index, enabled }) => {
      const expected = enabled ? 'Enabled' : 'Disabled'
      const actual = index < states.length ? fuseStateName(states[index]) : 'missing'
      return actual === expected
        ? []
        : [`${where}${fuseName(index)} is ${actual}, expected ${expected}`]
    })
  })
}

function packagedPlatform(packagedPath) {
  if (packagedPath.endsWith('.app')) {
    return 'darwin'
  }
  return packagedPath.toLowerCase().endsWith('.exe') ? 'win32' : 'linux'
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

// Builder writes Info.plist and the Windows resource with these libraries; it is always installed
// where packaging or the verify script runs.
function builderModule(name) {
  return createRequire(require.resolve('app-builder-lib'))(name)
}

// The archive Electron looks up, relative to Contents on macOS and to the exe's folder on Windows.
const MAC_APP_ASAR = 'Resources/app.asar'
const WINDOWS_APP_ASAR = 'resources\\app.asar'

function isNonEmptyString(value) {
  return typeof value === 'string' && value !== ''
}

// Electron 45 reads ElectronAsarIntegrity[Resources/app.asar] and needs algorithm SHA256 and a hash.
function macAsarIntegrityProblems(app) {
  const missing = [`Info.plist has no SHA256 ElectronAsarIntegrity entry for ${MAC_APP_ASAR}`]
  let infoPlist
  try {
    infoPlist = builderModule('plist').parse(
      readFileSync(join(app, 'Contents', 'Info.plist'), 'utf8')
    )
  } catch (error) {
    return [`Info.plist could not be parsed: ${error.message}`]
  }
  const payload = infoPlist?.ElectronAsarIntegrity?.[MAC_APP_ASAR]
  return payload?.algorithm === 'SHA256' && isNonEmptyString(payload.hash) ? [] : missing
}

function sameResourceName(name, expected) {
  return typeof name === 'string' && name.toLowerCase() === expected.toLowerCase()
}

// Electron 45 loads the Integrity/ElectronAsar resource, a JSON list of { file, alg, value },
// and matches its lowercased path against resources\app.asar.
function windowsAsarIntegrityProblems(exe) {
  const missing = [`the executable has no ElectronAsar integrity entry for ${WINDOWS_APP_ASAR}`]
  const { NtExecutable, NtExecutableResource } = builderModule('resedit')
  let resources
  try {
    // resedit refuses a signed executable unless told to skip its certificate table.
    resources = NtExecutableResource.from(NtExecutable.from(exe, { ignoreCert: true })).entries
  } catch (error) {
    return [`the executable's resources could not be read: ${error.message}`]
  }
  const resource = resources.find(
    ({ type, id }) => sameResourceName(type, 'Integrity') && sameResourceName(id, 'ElectronAsar')
  )
  if (!resource) {
    return missing
  }
  let entries
  try {
    entries = JSON.parse(Buffer.from(resource.bin).toString('utf8'))
  } catch {
    return ['the ElectronAsar integrity resource is not JSON']
  }
  const found =
    Array.isArray(entries) &&
    entries.some(
      (entry) =>
        isNonEmptyString(entry?.file) &&
        entry.file.toLowerCase() === WINDOWS_APP_ASAR &&
        isNonEmptyString(entry.alg) &&
        entry.alg.toLowerCase() === 'sha256' &&
        isNonEmptyString(entry.value)
    )
  return found ? [] : missing
}

/** Problems that would let a packaged app ship without Orca's fuses, or fail to launch with them. */
function packagedElectronFuseProblems(packagedPath) {
  const fuseFile = electronFuseFile(packagedPath)
  if (!existsSync(fuseFile)) {
    return [`missing ${fuseFile}`]
  }
  const fuseBinary = readFileSync(fuseFile)
  const platform = packagedPlatform(packagedPath)
  const problems = electronFuseProblems(fuseBinary, platform)
  // With the integrity fuse on, Electron aborts at launch when builder's asar hash is missing.
  if (platform === 'darwin') {
    problems.push(...macAsarIntegrityProblems(packagedPath))
  } else if (platform === 'win32' && WINDOWS_ASAR_INTEGRITY) {
    problems.push(...windowsAsarIntegrityProblems(fuseBinary))
  }
  return problems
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
  await context.packager.addElectronFuses(
    context,
    electronFuseFlipConfig(context.electronPlatformName)
  )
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
  if (context.electronPlatformName === 'win32') {
    // Off CI with a signing certificate, builder's signing step copies a cached Orca.exe over this
    // one when the app, icon and signing config match; that key leaves out fuses, so an entry from
    // an earlier fuse policy would undo the flip. Drop it so signing edits the flipped binary.
    const { Arch } = builderModule('builder-util')
    rmSync(join(context.outDir, '.cache', Arch[context.arch]), { recursive: true, force: true })
  }
  const problems = packagedElectronFuseProblems(packagedPath)
  if (problems.length > 0) {
    throw new Error(`[electron-fuses] ${packagedPath}: ${problems.join('; ')}`)
  }
  console.log(`[electron-fuses] ${packagedPath}\n${describeElectronFuses(packagedPath).join('\n')}`)
}

module.exports = {
  WINDOWS_ASAR_INTEGRITY,
  applyElectronFuses,
  describeElectronFuses,
  electronFuseFlipConfig,
  electronFuseProblems,
  packagedElectronFuseProblems,
  readElectronFuseWires,
  windowsAsarIntegrityProblems
}
