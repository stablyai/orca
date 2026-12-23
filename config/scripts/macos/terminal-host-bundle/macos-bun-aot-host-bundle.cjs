// Gives the bundled Bun AOT runtime Orca's own app identity, so launchd can run the terminal daemon on it.
const {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync
} = require('node:fs')
const { spawnSync } = require('node:child_process')
const { basename, dirname, join, relative } = require('node:path')
const { bunAotSqliteLibraryPath } = require('../../../bundled-bun-aot-runtime.cjs')
const {
  assertMacExecutableUuid,
  rewriteMachOUuids
} = require('../../desktop-distribution/macos/macos-executable-uuid.cjs')
const {
  MAC_TERMINAL_HOST_NAME,
  buildMacTerminalHostInfo,
  findMacTerminalHostInfoProblems,
  hasAllowJitEntitlement,
  lipoArchsToNodeArchs,
  parseBuildVersionMinos,
  readCodesignDetails,
  readPlist,
  spawnChecked,
  writePlist
} = require('./macos-terminal-host-bundle.cjs')

/** `runtimePath` is the public `runtime/bun-aot/orca-runtime`; the bundle beside it holds the only copy. */
function macBunAotHostPaths(runtimePath) {
  const bundle = join(dirname(runtimePath), `${MAC_TERMINAL_HOST_NAME}.app`)
  const contents = join(bundle, 'Contents')
  const executable = join(contents, 'MacOS', MAC_TERMINAL_HOST_NAME)
  return {
    bundle,
    infoPlist: join(contents, 'Info.plist'),
    executable,
    sqliteLibrary: bunAotSqliteLibraryPath(executable),
    processQueryBin: join(contents, 'MacOS', 'orca-process-query'),
    icon: join(contents, 'Resources', 'icon.icns'),
    terminalHostBin: join(contents, 'Resources', 'daemon', 'bin', 'orca-terminal-host')
  }
}

const BUN_AOT_MAGIC = Buffer.from('BUNAOT01')
/** The compiled code's header is the magic, an 8-byte hash, then the LC_UUID of the Bun it belongs to. */
const BUN_AOT_UUID_OFFSET = 16

/** Bun refuses compiled code whose header names another LC_UUID, so both change together. */
function rewriteBunAotUuid(buffer, appId, uuidName) {
  const [{ before, after }] = rewriteMachOUuids(buffer, appId, uuidName)
  const uuidBytes = (uuid) => Buffer.from(uuid.replaceAll('-', ''), 'hex')
  const slots = []
  for (
    let at = buffer.indexOf(BUN_AOT_MAGIC);
    at !== -1;
    at = buffer.indexOf(BUN_AOT_MAGIC, at + 1)
  ) {
    const slot = at + BUN_AOT_UUID_OFFSET
    if (buffer.subarray(slot, slot + 16).equals(uuidBytes(before))) {
      slots.push(slot)
    }
  }
  if (slots.length !== 1) {
    throw new Error(
      `[macos-bun-aot-host] expected one compiled-code header naming ${before}, found ${slots.length}`
    )
  }
  uuidBytes(after).copy(buffer, slots[0])
  return { before, after }
}

/** Leaves the signature invalid; the bundle is signed next. */
function giveBunAotExecutableUuid(executable, appId, uuidName) {
  const buffer = readFileSync(executable)
  const { before, after } = rewriteBunAotUuid(buffer, appId, uuidName)
  writeFileSync(executable, buffer)
  console.log(`[macos-bun-aot-host] UUID ${before} -> ${after}`)
}

function readMinimumOs(executable) {
  const minimumOs = parseBuildVersionMinos(
    spawnChecked('/usr/bin/otool', ['-l', executable]).stdout
  )
  if (!minimumOs) {
    throw new Error(`[macos-bun-aot-host] ${executable} declares no minimum macOS`)
  }
  return minimumOs
}

/** Moves the staged runtime into a signed bundle and leaves links at its public paths. */
async function buildMacBunAotHost({
  appPath,
  runtimePath,
  iconPath,
  entitlementsPath,
  usageDescriptions,
  signCode
}) {
  const paths = macBunAotHostPaths(runtimePath)
  mkdirSync(dirname(paths.executable), { recursive: true })
  mkdirSync(dirname(paths.terminalHostBin), { recursive: true })
  renameSync(runtimePath, paths.executable)
  renameSync(bunAotSqliteLibraryPath(runtimePath), paths.sqliteLibrary)
  cpSync(iconPath, paths.icon)
  cpSync(join(appPath, 'Contents', 'Resources', 'bin', 'orca-terminal-host'), paths.terminalHostBin)
  cpSync(join(appPath, 'Contents', 'MacOS', 'orca-process-query'), paths.processQueryBin)
  for (const helper of [paths.terminalHostBin, paths.processQueryBin]) {
    chmodSync(helper, 0o755)
  }
  const appInfo = readPlist(join(appPath, 'Contents', 'Info.plist'))
  // Terminals' responsible process is this executable, so it needs the app's Local Network UUID (#21988).
  giveBunAotExecutableUuid(paths.executable, appInfo.CFBundleIdentifier, basename(appPath, '.app'))
  writePlist(
    paths.infoPlist,
    buildMacTerminalHostInfo({
      appInfo,
      usageDescriptions,
      minimumOs: readMinimumOs(paths.executable)
    })
  )
  for (const code of [paths.sqliteLibrary, paths.terminalHostBin, paths.processQueryBin]) {
    await signCode(code, {})
  }
  await signCode(paths.bundle, { entitlements: entitlementsPath })
  for (const [link, target] of [
    [runtimePath, paths.executable],
    [bunAotSqliteLibraryPath(runtimePath), paths.sqliteLibrary]
  ]) {
    symlinkSync(relative(dirname(link), target), link)
  }
  return paths
}

/** Fails packaging on any layout, plist, architecture, UUID or signature drift. */
function verifyMacBunAotHost({ appPath, runtimePath, arch, usageDescriptions, expectedTeamId }) {
  const paths = macBunAotHostPaths(runtimePath)
  const missing = Object.values(paths).filter((path) => !existsSync(path))
  if (missing.length > 0) {
    throw new Error(`[macos-bun-aot-host] missing ${missing.join(', ')}`)
  }
  const appId = readPlist(join(appPath, 'Contents', 'Info.plist')).CFBundleIdentifier
  const minimumOs = readMinimumOs(paths.executable)
  const problems = findMacTerminalHostInfoProblems(readPlist(paths.infoPlist), {
    appId,
    usageDescriptions,
    minimumOs
  })
  try {
    assertMacExecutableUuid(paths.executable, appId, basename(appPath, '.app'))
  } catch (error) {
    problems.push(error.message)
  }
  for (const binary of [
    paths.executable,
    paths.sqliteLibrary,
    paths.terminalHostBin,
    paths.processQueryBin
  ]) {
    const archs = lipoArchsToNodeArchs(spawnChecked('/usr/bin/lipo', ['-archs', binary]).stdout)
    if (archs.length !== 1 || archs[0] !== arch) {
      problems.push(`${binary} has architectures ${archs.join(',')}, expected ${arch}`)
    }
  }
  const { identifier, teamId } = readCodesignDetails(paths.bundle)
  if (identifier !== appId) {
    problems.push(`signed identifier is ${identifier}, expected ${appId}`)
  }
  if (expectedTeamId && teamId !== expectedTeamId) {
    problems.push(`signed team is ${teamId}, expected ${expectedTeamId}`)
  }
  if (!hasAllowJitEntitlement(paths.bundle)) {
    problems.push('the signature lacks the allow-jit entitlement Bun needs')
  }
  const verified = spawnSync('/usr/bin/codesign', ['--verify', '--strict', paths.bundle], {
    encoding: 'utf8'
  })
  if (verified.status !== 0) {
    problems.push(`codesign --verify --strict failed: ${verified.stderr.trim()}`)
  }
  if (problems.length > 0) {
    throw new Error(`[macos-bun-aot-host] ${problems.join('; ')}`)
  }
  console.log(`[macos-bun-aot-host] OK — ${paths.bundle} (${arch}, macOS ${minimumOs}+)`)
}

module.exports = {
  buildMacBunAotHost,
  macBunAotHostPaths,
  rewriteBunAotUuid,
  verifyMacBunAotHost
}
