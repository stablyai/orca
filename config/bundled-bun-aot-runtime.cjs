const { spawnSync } = require('node:child_process')
const { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, rmSync } = require('node:fs')
const { dirname, join, resolve } = require('node:path')
const { verifyNativeBinaryFormat } = require('./scripts/native-build/native-binary-format.mjs')

// Relative path inside packaged resources dir shared by main runtime resolver and CLI launchers.
const BUNDLED_BUN_AOT_RESOURCE_SEGMENTS = ['runtime', 'bun-aot']
// Why: afterPack signs the bundled Bun AOT Mach-O with app entitlements before outer app signing.
const BUNDLED_BUN_AOT_MAC_SIGN_IGNORE = [
  '/Contents/Resources/runtime/bun-aot/orca-runtime(?:\\.libsqlite3\\.dylib)?$',
  '/Contents/Resources/runtime/bun-aot/orca-daemon-runtime$',
  '/Contents/Resources/runtime/bun-aot/Orca Agents\\.app(?:/|$)'
]

/** Matches `bunAotSqliteLibraryPath` in src/shared/runtime/bun-aot-sqlite-library.ts. */
function bunAotSqliteLibraryPath(binaryPath) {
  return `${binaryPath}.libsqlite3.dylib`
}

function resolveBundledBunAotCliVersion(rootPackageVersion, env = process.env) {
  const isHourly =
    env.ORCA_MAC_HOURLY === '1' || env.ORCA_WIN_HOURLY === '1' || env.ORCA_LINUX_HOURLY === '1'
  const isAdhoc =
    env.ORCA_MAC_ADHOC === '1' || env.ORCA_WIN_ADHOC === '1' || env.ORCA_LINUX_ADHOC === '1'
  const isRelease = env.ORCA_MAC_RELEASE === '1' || isHourly || isAdhoc
  const override = isHourly
    ? env.ORCA_HOURLY_BUILD_VERSION?.trim()
    : isAdhoc
      ? env.ORCA_ADHOC_BUILD_VERSION?.trim()
      : isRelease
        ? undefined
        : env.ORCA_LOCAL_BUILD_VERSION?.trim()
  return override || rootPackageVersion
}

function bundledBunAotBinaryName(platform) {
  return platform === 'win32' ? 'orca-runtime.exe' : 'orca-runtime'
}

function isBundledBunAotRuntimeRequired(env = process.env) {
  return env.ORCA_REQUIRE_BUNDLED_BUN_AOT_RUNTIME === '1'
}

function resolveConfiguredBundledBunAotSourcePath(platform, arch, env = process.env) {
  const configured = env.ORCA_BUNDLED_BUN_AOT_RUNTIME?.trim()
  if (!configured) {
    return null
  }
  if (configured.includes('${arch}')) {
    return resolve(configured.replaceAll('${arch}', arch))
  }
  const candidate = resolve(configured)
  if (existsSync(candidate) && lstatSync(candidate).isDirectory()) {
    const exe = platform === 'win32' ? '.exe' : ''
    const archNamed = join(candidate, `orca-runtime-${platform}-${arch}${exe}`)
    if (existsSync(archNamed)) {
      return archNamed
    }
    if (platform === process.platform && arch === process.arch) {
      const hostNamed = join(candidate, bundledBunAotBinaryName(platform))
      if (existsSync(hostNamed)) {
        return hostNamed
      }
    }
    return archNamed
  }
  return candidate
}

function binaryFormatOptions(platform) {
  return platform === 'linux' ? { libc: 'glibc' } : {}
}

/**
 * Validates that any configured or required Bun AOT binary exists as a regular file matching the
 * target platform/arch binary format before electron-builder spends time packing the app.
 */
function assertBundledBunAotRuntimeReady(platform, arch, env = process.env) {
  const required = isBundledBunAotRuntimeRequired(env)
  const sourcePath = resolveConfiguredBundledBunAotSourcePath(platform, arch, env)
  if (!sourcePath) {
    if (required) {
      throw new Error(
        'ORCA_REQUIRE_BUNDLED_BUN_AOT_RUNTIME=1 but ORCA_BUNDLED_BUN_AOT_RUNTIME is unset; ' +
          'build orca-runtime for this target first and pass its path.'
      )
    }
    return null
  }
  if (arch === 'universal') {
    throw new Error(
      `Bundled Bun AOT runtime is not supported for universal ${platform} slices; package single-arch slices.`
    )
  }
  if (!existsSync(sourcePath)) {
    throw new Error(`Bundled Bun AOT runtime source does not exist: ${sourcePath}`)
  }
  if (!lstatSync(sourcePath).isFile()) {
    throw new Error(`Bundled Bun AOT runtime source must be a regular file: ${sourcePath}`)
  }
  verifyNativeBinaryFormat(sourcePath, platform, arch, binaryFormatOptions(platform))
  if (platform === 'darwin') {
    const libraryPath = bunAotSqliteLibraryPath(sourcePath)
    if (!existsSync(libraryPath)) {
      throw new Error(`Bundled Bun AOT runtime has no SQLite library: ${libraryPath}`)
    }
  }
  return sourcePath
}

/**
 * Copies the verified Bun AOT binary into `resources/runtime/bun-aot/orca-runtime[.exe]`.
 * Returns the staged binary path, or null when bundling is not enabled for this build.
 */
function stageBundledBunAotRuntime({ resourcesDir, platform, arch, env = process.env }) {
  const sourcePath = assertBundledBunAotRuntimeReady(platform, arch, env)
  if (!sourcePath) {
    console.log('[bundled-bun-aot-runtime] skipped: ORCA_BUNDLED_BUN_AOT_RUNTIME not set')
    return null
  }
  const destPath = join(
    resourcesDir,
    ...BUNDLED_BUN_AOT_RESOURCE_SEGMENTS,
    bundledBunAotBinaryName(platform)
  )
  mkdirSync(dirname(destPath), { recursive: true })
  rmSync(destPath, { force: true })
  copyFileSync(sourcePath, destPath)
  if (platform !== 'win32') {
    chmodSync(destPath, 0o755)
  }
  verifyNativeBinaryFormat(destPath, platform, arch, binaryFormatOptions(platform))
  if (platform === 'darwin') {
    const libraryPath = bunAotSqliteLibraryPath(destPath)
    copyFileSync(bunAotSqliteLibraryPath(sourcePath), libraryPath)
    chmodSync(libraryPath, 0o755)
  }
  console.log(`[bundled-bun-aot-runtime] staged ${destPath} (${platform}/${arch})`)
  return destPath
}

/**
 * Copies the JIT terminal daemon beside `orca-runtime`. No release sets its source yet, so apps ship
 * without it and their daemon stays on Node.
 */
function stageBundledDaemonJitRuntime({ resourcesDir, platform, arch, env = process.env }) {
  const configured = env.ORCA_BUNDLED_DAEMON_JIT_RUNTIME?.trim()
  if (!configured) {
    return null
  }
  const sourcePath = resolve(configured)
  verifyNativeBinaryFormat(sourcePath, platform, arch, binaryFormatOptions(platform))
  const destPath = join(
    resourcesDir,
    ...BUNDLED_BUN_AOT_RESOURCE_SEGMENTS,
    platform === 'win32' ? 'orca-daemon-runtime.exe' : 'orca-daemon-runtime'
  )
  mkdirSync(dirname(destPath), { recursive: true })
  rmSync(destPath, { force: true })
  copyFileSync(sourcePath, destPath)
  if (platform !== 'win32') {
    chmodSync(destPath, 0o755)
  }
  return destPath
}

function buildSmokeEnv(env) {
  const next = { ...env }
  delete next.BUN_BE_BUN
  delete next.BUN_OPTIONS
  delete next.ORCA_APP_RESOURCES_PATH
  delete next.ORCA_CLI_EMBEDDED_VERSION_ONLY
  delete next.ORCA_DISABLE_BUN_AOT_RUNTIME
  delete next.ORCA_DESKTOP_BUN_AOT_RUNTIME
  return next
}

function runInternalChildProbe(stagedPath, childArgs, { platform, arch, env, extraEnv }) {
  const result = spawnSync(stagedPath, ['--orca-internal-child', ...childArgs], {
    encoding: 'utf8',
    timeout: 15_000,
    env: { ...buildSmokeEnv(env), ...extraEnv }
  })
  if (result.error || result.status !== 0) {
    throw new Error(
      `[bundled-bun-aot-runtime] staged binary smoke failed (${platform}/${arch}, ` +
        `status=${result.status}, signal=${result.signal ?? 'none'}, ` +
        `error=${result.error?.message ?? 'none'}): ${(result.stderr || result.stdout || '').trim()}`
    )
  }
  return (result.stdout || '').trim()
}

function runCliVersionProbe(stagedPath, options) {
  return runInternalChildProbe(stagedPath, ['cli', '--version'], options)
}

/**
 * Smoke-tests the staged (and on macOS, already-signed) bundled Bun AOT binary on host-runnable
 * slices to catch broken signing, stale binaries, or incompatible host ABI before shipping.
 */
function verifyBundledBunAotRuntimeSmoke(
  stagedPath,
  {
    platform,
    arch,
    canExecuteTargetArch,
    expectedVersion,
    allowedEmbeddedVersions,
    env = process.env
  }
) {
  if (!stagedPath) {
    return
  }
  if (!canExecuteTargetArch || platform !== process.platform) {
    console.log(
      `[bundled-bun-aot-runtime] skipped smoke probe on cross-target slice (${platform}/${arch} on ${process.platform}/${process.arch})`
    )
    return
  }
  const actualVersion = runCliVersionProbe(stagedPath, { platform, arch, env })
  if (expectedVersion && actualVersion !== expectedVersion) {
    throw new Error(
      `[bundled-bun-aot-runtime] staged binary version mismatch: expected ${expectedVersion}, got "${actualVersion}"`
    )
  }
  const embeddedAllowList =
    allowedEmbeddedVersions ?? (expectedVersion ? [expectedVersion] : undefined)
  if (embeddedAllowList && embeddedAllowList.length > 0) {
    const embeddedVersion = runCliVersionProbe(stagedPath, {
      platform,
      arch,
      env,
      extraEnv: { ORCA_CLI_EMBEDDED_VERSION_ONLY: '1' }
    })
    if (!embeddedAllowList.includes(embeddedVersion)) {
      throw new Error(
        `[bundled-bun-aot-runtime] staged binary embedded build version mismatch: expected ${embeddedAllowList.join(' or ')}, got "${embeddedVersion}"`
      )
    }
  }
  // On macOS this also proves the signed runtime may load the signed library.
  const sqlite = runInternalChildProbe(stagedPath, ['sqlite-probe'], { platform, arch, env })
  console.log(
    `[bundled-bun-aot-runtime] OK — staged binary verified (${platform}/${arch}, cli ${actualVersion}, sqlite ${sqlite})`
  )
}

module.exports = {
  BUNDLED_BUN_AOT_MAC_SIGN_IGNORE,
  BUNDLED_BUN_AOT_RESOURCE_SEGMENTS,
  assertBundledBunAotRuntimeReady,
  bunAotSqliteLibraryPath,
  bundledBunAotBinaryName,
  isBundledBunAotRuntimeRequired,
  resolveBundledBunAotCliVersion,
  resolveConfiguredBundledBunAotSourcePath,
  stageBundledBunAotRuntime,
  stageBundledDaemonJitRuntime,
  verifyBundledBunAotRuntimeSmoke
}
