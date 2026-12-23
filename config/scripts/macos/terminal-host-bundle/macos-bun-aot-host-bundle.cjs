// Gives the bundled Bun AOT runtime Orca's own app identity, so launchd can run the terminal daemon on it.
const { chmodSync, cpSync, existsSync, mkdirSync, renameSync, symlinkSync } = require('node:fs')
const { spawnSync } = require('node:child_process')
const { basename, dirname, join, relative } = require('node:path')
const { bunAotSqliteLibraryPath } = require('../../../bundled-bun-aot-runtime.cjs')
const {
  assertMacExecutableUuid
} = require('../../desktop-distribution/macos/macos-executable-uuid.cjs')
const {
  MAC_TERMINAL_HOST_NAME,
  buildMacTerminalHostInfo,
  findMacTerminalHostInfoProblems,
  findTerminalHostIdentityProblems,
  lipoArchsToNodeArchs,
  parseBuildVersionMinos,
  placeTerminalHost,
  readCodesignDetails,
  readEntitlements,
  readPlist,
  signTerminalHost,
  spawnChecked,
  writePlist
} = require('./macos-terminal-host-bundle.cjs')

/** Signed proof of which helper this is: the app and the Node helper share its identifier and team. */
const RUNTIME_INFO_KEY = 'OrcaAgentsRuntime'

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
    terminalHostBin: join(contents, 'MacOS', 'orca-terminal-host')
  }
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
  mkdirSync(dirname(paths.icon), { recursive: true })
  renameSync(runtimePath, paths.executable)
  renameSync(bunAotSqliteLibraryPath(runtimePath), paths.sqliteLibrary)
  cpSync(iconPath, paths.icon)
  cpSync(join(appPath, 'Contents', 'MacOS', 'orca-process-query'), paths.processQueryBin)
  chmodSync(paths.processQueryBin, 0o755)
  const appInfo = readPlist(join(appPath, 'Contents', 'Info.plist'))
  const appId = appInfo.CFBundleIdentifier
  placeTerminalHost(appPath, paths.terminalHostBin, appId)
  writePlist(paths.infoPlist, {
    ...buildMacTerminalHostInfo({
      appInfo,
      usageDescriptions,
      minimumOs: readMinimumOs(paths.executable)
    }),
    [RUNTIME_INFO_KEY]: 'bun-aot'
  })
  for (const code of [paths.sqliteLibrary, paths.processQueryBin]) {
    await signCode(code, {})
  }
  await signTerminalHost(paths.terminalHostBin, { appId, entitlementsPath, signCode })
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
  const info = readPlist(paths.infoPlist)
  const problems = findMacTerminalHostInfoProblems(info, { appId, usageDescriptions, minimumOs })
  if (info[RUNTIME_INFO_KEY] !== 'bun-aot') {
    problems.push(`${RUNTIME_INFO_KEY} is ${info[RUNTIME_INFO_KEY]}, expected bun-aot`)
  }
  try {
    for (const binary of [paths.executable, paths.terminalHostBin]) {
      assertMacExecutableUuid(binary, appId, basename(appPath, '.app'))
    }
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
  problems.push(...findTerminalHostIdentityProblems(paths))
  if (!readEntitlements(paths.bundle)['com.apple.security.cs.allow-jit']) {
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
  verifyMacBunAotHost
}
