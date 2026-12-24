// Gives the JIT terminal daemon the identity of a release's Node helper, so launchd can run either.
const { chmodSync, cpSync, existsSync, mkdirSync, rmSync } = require('node:fs')
const { spawnSync } = require('node:child_process')
const { dirname, join } = require('node:path')
const { isDeepStrictEqual } = require('node:util')
const {
  assertMacExecutableUuid
} = require('../../desktop-distribution/macos/macos-executable-uuid.cjs')
const {
  MAC_TERMINAL_HOST_NAME,
  findTerminalHostIdentityProblems,
  lipoArchsToNodeArchs,
  parseBuildVersionMinos,
  readCodesignDetails,
  readEntitlements,
  readPlist,
  spawnChecked,
  writePlist
} = require('./macos-terminal-host-bundle.cjs')

/** Signed proof of which helper this is: the app and the Node helper share its identifier and team. */
const RUNTIME_INFO_KEY = 'OrcaAgentsRuntime'
const RUNTIME_KIND = 'bun-jit'
const APP_NAME = 'Orca'

function macHelperPaths(bundle) {
  const contents = join(bundle, 'Contents')
  return {
    bundle,
    infoPlist: join(contents, 'Info.plist'),
    executable: join(contents, 'MacOS', MAC_TERMINAL_HOST_NAME),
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
    throw new Error(`[macos-daemon-jit-host] ${executable} declares no minimum macOS`)
  }
  return minimumOs
}

/** The Info.plist both helpers of a version share, apart from what names the runtime. */
function expectedInfo(nodeHelper, executable) {
  return {
    ...readPlist(macHelperPaths(nodeHelper).infoPlist),
    LSMinimumSystemVersion: readMinimumOs(executable),
    [RUNTIME_INFO_KEY]: RUNTIME_KIND
  }
}

/** Takes the signed native helpers from `nodeHelper`, so only the runtime and the outer seal are new. */
async function buildMacDaemonJitHost({
  nodeHelper,
  runtimePath,
  bundle,
  entitlementsPath,
  signCode
}) {
  const source = macHelperPaths(nodeHelper)
  const paths = macHelperPaths(bundle)
  rmSync(bundle, { recursive: true, force: true })
  mkdirSync(dirname(paths.executable), { recursive: true })
  mkdirSync(dirname(paths.icon), { recursive: true })
  cpSync(runtimePath, paths.executable)
  chmodSync(paths.executable, 0o755)
  for (const name of ['icon', 'processQueryBin', 'terminalHostBin']) {
    cpSync(source[name], paths[name])
  }
  writePlist(paths.infoPlist, expectedInfo(nodeHelper, paths.executable))
  await signCode(paths.bundle, { entitlements: entitlementsPath })
}

/** Fails on any difference from the Node helper that macOS could judge the terminal by. */
function verifyMacDaemonJitHost({ nodeHelper, bundle, arch, expectedTeamId }) {
  const paths = macHelperPaths(bundle)
  const missing = Object.values(paths).filter((path) => !existsSync(path))
  if (missing.length > 0) {
    throw new Error(`[macos-daemon-jit-host] missing ${missing.join(', ')}`)
  }
  const problems = []
  const info = readPlist(paths.infoPlist)
  const expected = expectedInfo(nodeHelper, paths.executable)
  for (const key of new Set([...Object.keys(info), ...Object.keys(expected)])) {
    if (!isDeepStrictEqual(info[key], expected[key])) {
      problems.push(
        `${key} is ${JSON.stringify(info[key])}, expected ${JSON.stringify(expected[key])}`
      )
    }
  }
  try {
    for (const binary of [paths.executable, paths.terminalHostBin]) {
      assertMacExecutableUuid(binary, info.CFBundleIdentifier, APP_NAME)
    }
  } catch (error) {
    problems.push(error.message)
  }
  for (const binary of [paths.executable, paths.terminalHostBin, paths.processQueryBin]) {
    const archs = lipoArchsToNodeArchs(spawnChecked('/usr/bin/lipo', ['-archs', binary]).stdout)
    if (archs.length !== 1 || archs[0] !== arch) {
      problems.push(`${binary} has architectures ${archs.join(',')}, expected ${arch}`)
    }
  }
  const [node, jit] = [nodeHelper, bundle].map((path) => ({
    ...readCodesignDetails(path),
    entitlements: Object.keys(readEntitlements(path)).sort().join(', ')
  }))
  for (const key of ['identifier', 'teamId', 'entitlements']) {
    if (jit[key] !== node[key]) {
      problems.push(`signed ${key} is ${jit[key]}, the Node helper has ${node[key]}`)
    }
  }
  if (expectedTeamId && jit.teamId !== expectedTeamId) {
    problems.push(`signed team is ${jit.teamId}, expected ${expectedTeamId}`)
  }
  problems.push(...findTerminalHostIdentityProblems(paths))
  const verified = spawnSync('/usr/bin/codesign', ['--verify', '--strict', bundle], {
    encoding: 'utf8'
  })
  if (verified.status !== 0) {
    problems.push(`codesign --verify --strict failed: ${verified.stderr.trim()}`)
  }
  if (problems.length > 0) {
    throw new Error(`[macos-daemon-jit-host] ${problems.join('; ')}`)
  }
  console.log(
    `[macos-daemon-jit-host] OK - ${bundle} matches ${nodeHelper}: ${JSON.stringify(jit)}, ${arch}, macOS ${info.LSMinimumSystemVersion}+`
  )
}

/** Only regular files and folders: the app refuses anything else. */
function archiveMacDaemonJitHost(bundle, tarPath) {
  spawnChecked('/usr/bin/tar', [
    '--format',
    'ustar',
    '--no-xattrs',
    '--no-mac-metadata',
    '--no-acls',
    '--no-fflags',
    '-cf',
    tarPath,
    '-C',
    dirname(bundle),
    `${MAC_TERMINAL_HOST_NAME}.app`
  ])
}

module.exports = {
  archiveMacDaemonJitHost,
  buildMacDaemonJitHost,
  macHelperPaths,
  verifyMacDaemonJitHost
}
