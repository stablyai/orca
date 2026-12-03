// The signed `com.stablyai.orca` helper `.app` bundle that runs the Rust `orca-terminal-host`
// under launchd while inheriting Orca.app's TCC grants (Downloads, Desktop, Documents, FDA)
// and Local Network UUID identity.
const { spawnSync } = require('node:child_process')
const { chmodSync, cpSync, existsSync, mkdirSync, rmSync, writeFileSync } = require('node:fs')
const { basename, join } = require('node:path')
const {
  assertMacExecutableUuid,
  giveMacExecutableUniqueUuid
} = require('../../desktop-distribution/macos/macos-executable-uuid.cjs')

const MAC_RUST_TERMINAL_HOST_NAME = 'Orca Terminal Host'
const MAC_RUST_TERMINAL_HOST_EXECUTABLE = 'Orca Terminal Host'
const macRustTerminalHostSignIgnore = [
  `/Contents/Helpers/${MAC_RUST_TERMINAL_HOST_NAME}\\.app(/|$)`
]
const FORBIDDEN_INFO_KEYS = [
  'CFBundleURLTypes',
  'CFBundleDocumentTypes',
  'UTExportedTypeDeclarations',
  'UTImportedTypeDeclarations',
  'NSServices'
]
const LIPO_ARCH_TO_NODE_ARCH = { x86_64: 'x64', arm64: 'arm64' }

function macAppExecutableName(appPath) {
  return basename(appPath, '.app')
}

function macRustTerminalHostPaths(appPath) {
  const bundle = join(appPath, 'Contents', 'Helpers', `${MAC_RUST_TERMINAL_HOST_NAME}.app`)
  const contents = join(bundle, 'Contents')
  return {
    bundle,
    infoPlist: join(contents, 'Info.plist'),
    executable: join(contents, 'MacOS', MAC_RUST_TERMINAL_HOST_EXECUTABLE),
    icon: join(contents, 'Resources', 'icon.icns'),
    sourceBinary: join(appPath, 'Contents', 'Resources', 'bin', 'orca-terminal-host')
  }
}

function spawnChecked(program, args) {
  const result = spawnSync(program, args, { encoding: 'utf8' })
  if (result.error || result.status !== 0) {
    throw new Error(
      `[macos-rust-terminal-host] ${program} ${args.join(' ')} failed: ${result.error?.message ?? result.stderr}`
    )
  }
  return result
}

function readPlist(path) {
  return JSON.parse(spawnChecked('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path]).stdout)
}

function writePlist(path, value) {
  writeFileSync(path, JSON.stringify(value))
  spawnChecked('/usr/bin/plutil', ['-convert', 'xml1', path])
}

function buildMacRustTerminalHostInfo({ appInfo, usageDescriptions }) {
  return {
    ...usageDescriptions,
    CFBundleIdentifier: appInfo.CFBundleIdentifier,
    CFBundleName: MAC_RUST_TERMINAL_HOST_NAME,
    CFBundleDisplayName: MAC_RUST_TERMINAL_HOST_NAME,
    CFBundleExecutable: MAC_RUST_TERMINAL_HOST_EXECUTABLE,
    CFBundlePackageType: 'APPL',
    CFBundleInfoDictionaryVersion: '6.0',
    CFBundleIconFile: 'icon.icns',
    // Lower than the app's so LaunchServices ranks the helper below Orca.app among duplicates.
    CFBundleVersion: '0',
    CFBundleShortVersionString: appInfo.CFBundleShortVersionString,
    LSMinimumSystemVersion: appInfo.LSMinimumSystemVersion || '13.4',
    LSUIElement: true
  }
}

/**
 * Assembles and signs `Orca.app/Contents/Helpers/Orca Terminal Host.app` with Orca.app's
 * bundle identifier, Mach-O UUID, usage descriptions, and entitlements so launchd-spawned
 * Rust terminal hosts inherit Orca.app's TCC grants without re-prompting.
 */
async function buildMacRustTerminalHost({
  appPath,
  iconPath,
  entitlementsPath,
  usageDescriptions,
  signCode,
  required = false
}) {
  const paths = macRustTerminalHostPaths(appPath)
  if (!existsSync(paths.sourceBinary)) {
    if (required) {
      throw new Error(`[macos-rust-terminal-host] missing ${paths.sourceBinary}`)
    }
    return null
  }
  const appInfo = readPlist(join(appPath, 'Contents', 'Info.plist'))
  const info = buildMacRustTerminalHostInfo({ appInfo, usageDescriptions })
  rmSync(paths.bundle, { recursive: true, force: true })
  mkdirSync(join(paths.bundle, 'Contents', 'MacOS'), { recursive: true })
  mkdirSync(join(paths.bundle, 'Contents', 'Resources'), { recursive: true })
  cpSync(paths.sourceBinary, paths.executable)
  chmodSync(paths.executable, 0o755)
  spawnChecked('/usr/bin/strip', ['-x', paths.executable])
  // Match Orca.app's main-executable UUID so Local Network privacy never flips its per-bundle-id cache.
  giveMacExecutableUniqueUuid(
    paths.executable,
    info.CFBundleIdentifier,
    macAppExecutableName(appPath)
  )
  cpSync(iconPath, paths.icon)
  writePlist(paths.infoPlist, info)
  await signCode(paths.bundle, { entitlements: entitlementsPath })
  return paths
}

function readCodesignDetails(bundle) {
  const output = spawnChecked('/usr/bin/codesign', ['-dvv', bundle]).stderr
  const field = (name) => new RegExp(`^${name}=(.*)$`, 'm').exec(output)?.[1] ?? null
  return { identifier: field('Identifier'), teamId: field('TeamIdentifier') }
}

function verifyMacRustTerminalHost({ appPath, arch, usageDescriptions, expectedTeamId }) {
  const paths = macRustTerminalHostPaths(appPath)
  const problems = []
  for (const key of ['executable', 'icon', 'infoPlist']) {
    if (!existsSync(paths[key])) {
      problems.push(`missing ${paths[key]}`)
    }
  }
  if (problems.length > 0) {
    throw new Error(`[macos-rust-terminal-host] ${problems.join('; ')}`)
  }
  const appId = readPlist(join(appPath, 'Contents', 'Info.plist')).CFBundleIdentifier
  const info = readPlist(paths.infoPlist)
  if (info.CFBundleIdentifier !== appId) {
    problems.push(`CFBundleIdentifier is ${info.CFBundleIdentifier}, expected ${appId}`)
  }
  for (const key of FORBIDDEN_INFO_KEYS) {
    if (Object.hasOwn(info, key)) {
      problems.push(`declares ${key}`)
    }
  }
  for (const [key, value] of Object.entries(usageDescriptions)) {
    if (JSON.stringify(info[key]) !== JSON.stringify(value)) {
      problems.push(`${key} differs from the app's`)
    }
  }
  try {
    assertMacExecutableUuid(paths.executable, appId, macAppExecutableName(appPath))
  } catch (error) {
    problems.push(error.message)
  }
  const archs = spawnChecked('/usr/bin/lipo', ['-archs', paths.executable])
    .stdout.trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((item) => LIPO_ARCH_TO_NODE_ARCH[item] ?? item)
  if (archs.length !== 1 || archs[0] !== arch) {
    problems.push(`${paths.executable} has architectures ${archs.join(',')}, expected ${arch}`)
  }
  const { identifier, teamId } = readCodesignDetails(paths.bundle)
  if (identifier !== appId) {
    problems.push(`signed identifier is ${identifier}, expected ${appId}`)
  }
  if (expectedTeamId && teamId !== expectedTeamId) {
    problems.push(`signed team is ${teamId}, expected ${expectedTeamId}`)
  }
  const verified = spawnSync('/usr/bin/codesign', ['--verify', '--strict', paths.bundle], {
    encoding: 'utf8'
  })
  if (verified.status !== 0) {
    problems.push(`codesign --verify --strict failed: ${verified.stderr.trim()}`)
  }
  if (problems.length > 0) {
    throw new Error(`[macos-rust-terminal-host] ${problems.join('; ')}`)
  }
  console.log(`[macos-rust-terminal-host] OK — ${paths.bundle} (${arch})`)
}

module.exports = {
  MAC_RUST_TERMINAL_HOST_NAME,
  MAC_RUST_TERMINAL_HOST_EXECUTABLE,
  buildMacRustTerminalHost,
  macRustTerminalHostPaths,
  macRustTerminalHostSignIgnore,
  verifyMacRustTerminalHost
}
