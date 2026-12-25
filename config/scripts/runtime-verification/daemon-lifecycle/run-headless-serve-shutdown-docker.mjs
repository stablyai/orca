#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const args = process.argv.slice(2)
const appImageArg = valueAfter('--appimage')
const platform = valueAfter('--platform') ?? 'linux/amd64'
const signalTarget = valueAfter('--signal-target') ?? 'app'
const entrypoint = valueAfter('--entrypoint') ?? 'app'
const intDelivery = valueAfter('--int-delivery') ?? 'foreground-process-group'
const launcherExecOverlay = args.includes('--launcher-exec-overlay')
const allEntrypoints = args.includes('--all-entrypoints')
if (
  allEntrypoints &&
  ['--entrypoint', '--signal-target', '--int-delivery', '--launcher-exec-overlay'].some((flag) =>
    args.includes(flag)
  )
) {
  fail('--all-entrypoints cannot be combined with individual case options')
}
// Bare AppRun is skipped: appimage TERMs/INTs the Electron AppRun starts; launcher covers process-group INT.
const cases = allEntrypoints
  ? [
      { entrypoint: 'launcher', signalTarget: 'app', intDelivery: 'foreground-process-group' },
      { entrypoint: 'appimage', signalTarget: 'serving-electron', intDelivery: 'pid' }
    ]
  : [{ entrypoint, signalTarget, intDelivery }]
if (!appImageArg) {
  fail('Usage: run-headless-serve-shutdown-docker.mjs --appimage /path/to/orca.AppImage')
}
if (!['app', 'serving-electron'].includes(signalTarget)) {
  fail(`Unsupported --signal-target: ${signalTarget}`)
}
if (!['app', 'appimage', 'launcher'].includes(entrypoint)) {
  fail(`Unsupported --entrypoint: ${entrypoint}`)
}
if (!['pid', 'foreground-process-group'].includes(intDelivery)) {
  fail(`Unsupported --int-delivery: ${intDelivery}`)
}
if (intDelivery === 'foreground-process-group' && signalTarget !== 'app') {
  fail('--int-delivery foreground-process-group requires --signal-target app')
}
if (launcherExecOverlay && entrypoint !== 'launcher') {
  fail('--launcher-exec-overlay requires --entrypoint launcher')
}

const appImage = resolve(appImageArg)
const shutdownDockerDirectory = resolve('config', 'docker', 'headless-serve-shutdown')
const shutdownDockerfile = resolve(shutdownDockerDirectory, 'Dockerfile')
if (!existsSync(appImage)) {
  fail(`AppImage not found: ${appImage}`)
}

const suffix = `${process.pid}-${Date.now()}`
const image = `orca-headless-serve-shutdown:${suffix}`
const artifactVolume = `orca-headless-serve-shutdown-${suffix}`
const sha256 = createHash('sha256').update(readFileSync(appImage)).digest('hex')

try {
  const buildArgs = [
    'build',
    '--platform',
    platform,
    ...(process.env.ORCA_SHUTDOWN_FIXTURE_CACHE_IMAGE
      ? ['--cache-from', process.env.ORCA_SHUTDOWN_FIXTURE_CACHE_IMAGE]
      : []),
    '-f',
    shutdownDockerfile,
    '-t',
    image,
    shutdownDockerDirectory
  ]
  // Why: apt fetches from archive.ubuntu.com stall or fail mid-sync; a second build usually lands on a healthy index.
  const firstBuild = docker(buildArgs, { allowFailure: true })
  if (firstBuild.status !== 0) {
    process.stderr.write(
      `${firstBuild.stdout}${firstBuild.stderr}\ndocker build failed with status ${firstBuild.status}; retrying once...\n`
    )
    docker(buildArgs)
  }
  docker(['volume', 'create', artifactVolume])
  docker([
    'run',
    '--rm',
    '--platform',
    platform,
    '--network',
    'none',
    '--read-only',
    '--cap-drop',
    'ALL',
    '--security-opt',
    'no-new-privileges',
    '--entrypoint',
    'bash',
    '-v',
    `${appImage}:/input/orca.AppImage:ro`,
    '-v',
    `${artifactVolume}:/artifacts`,
    image,
    '-lc',
    [
      'trap \'status=$?; if [ "$status" -ne 0 ]; then cat /artifacts/appimage-help.log /artifacts/appimage-extract.log 2>/dev/null || true; fi; exit "$status"\' EXIT',
      'test -r /input/orca.AppImage && test -x /input/orca.AppImage || { echo "FAIL: AppImage bind must be readable and executable" >&2; exit 1; }',
      'timeout --kill-after=5s 15s /input/orca.AppImage --appimage-help > /artifacts/appimage-help.log 2>&1',
      'cd /artifacts',
      'timeout --kill-after=10s 120s /input/orca.AppImage --appimage-extract > /artifacts/appimage-extract.log 2>&1',
      'mv squashfs-root root',
      launcherExecOverlay
        ? "sed -i 's/^ELECTRON_RUN_AS_NODE=1 /export ELECTRON_RUN_AS_NODE=1\\nexec /' /artifacts/root/resources/bin/orca-ide"
        : ':',
      'chmod -R a+rX /artifacts/root',
      'rm /artifacts/appimage-help.log /artifacts/appimage-extract.log'
    ].join(' && ')
  ])

  const runs = cases.flatMap(({ entrypoint, signalTarget, intDelivery }) => {
    console.log(
      JSON.stringify({
        type: 'appimage_under_test',
        appImage,
        sha256,
        platform,
        signalTarget,
        entrypoint,
        intDelivery,
        launcherExecOverlay
      })
    )
    return ['INT', 'TERM'].map((signal) => ({
      entrypoint,
      signal,
      promise: dockerAsync([
        'run',
        '--rm',
        '--init',
        '--platform',
        platform,
        '--shm-size',
        '256m',
        '--name',
        `orca-headless-serve-shutdown-${entrypoint}-${signal.toLowerCase()}-${suffix}`,
        '-e',
        `ORCA_SIGNAL_TARGET=${signalTarget}`,
        '-e',
        `ORCA_TEST_ENTRYPOINT=${entrypoint}`,
        '-e',
        `ORCA_INT_DELIVERY=${intDelivery}`,
        '-v',
        `${appImage}:/input/orca.AppImage:ro`,
        '-v',
        `${artifactVolume}:/artifacts:ro`,
        image,
        signal
      ])
    }))
  })
  const [startup, ...results] = await Promise.allSettled([
    runDesktopStartupOracle({ image, appImage, platform }),
    ...runs.map((entry) => entry.promise)
  ])
  const failedSignals = []
  for (const [index, outcome] of results.entries()) {
    const { entrypoint, signal } = runs[index]
    if (outcome.status === 'rejected') {
      process.stderr.write(
        `${entrypoint}:${signal} launch error: ${outcome.reason?.message ?? String(outcome.reason)}\n`
      )
      failedSignals.push(`${entrypoint}:${signal}:error`)
      continue
    }
    const result = outcome.value
    process.stdout.write(result.stdout)
    process.stderr.write(result.stderr)
    if (result.status !== 0) {
      failedSignals.push(`${entrypoint}:${signal}:${result.status}`)
    }
  }
  if (startup.status === 'rejected') {
    throw startup.reason
  }
  if (failedSignals.length > 0) {
    fail(`Shutdown oracle failed: ${failedSignals.join(', ')}`)
  }
  console.log('Headless serve packaged shutdown Docker validation passed.')
} finally {
  docker(['volume', 'rm', artifactVolume], { allowFailure: true })
  docker(['image', 'rm', image], { allowFailure: true })
}

async function runDesktopStartupOracle({ image, appImage, platform }) {
  console.log('Running original AppImage desktop startup oracle...')
  const fuseDevicePresent = existsSync('/dev/fuse')
  const startupOptions = [
    'run',
    '--rm',
    '--init',
    '--platform',
    platform,
    '--network',
    'none',
    '--read-only',
    '--tmpfs',
    '/tmp:rw,nosuid,nodev,exec,size=1g',
    '--shm-size',
    '256m',
    '--cap-drop',
    'ALL',
    '--cap-add',
    'SYS_ADMIN',
    // Only this oracle needs a nested PID namespace; the restricted CLI cases stay unchanged.
    '--security-opt',
    'seccomp=unconfined',
    '--security-opt',
    'apparmor=unconfined',
    ...(fuseDevicePresent ? ['--device', '/dev/fuse'] : ['--security-opt', 'no-new-privileges']),
    '--user',
    '0',
    '--entrypoint',
    '/usr/local/bin/run-appimage-desktop-startup-case',
    '-e',
    'ORCA_STARTUP_DIAGNOSTICS=1',
    '-v',
    `${appImage}:/input/orca.AppImage:ro`
  ]
  const launch = (extraOptions = []) =>
    dockerAsync([...startupOptions, ...extraOptions, image, '/input/orca.AppImage'])
  let result = await launch()
  process.stdout.write(result.stdout)
  process.stderr.write(result.stderr)
  const output = result.stdout + result.stderr
  // Device access alone does not prove that this fixture may mount the AppImage.
  if (
    result.status === 127 &&
    result.stdout.includes('AppImage desktop launch mode: fuse\n') &&
    output.includes(
      'FAIL: desktop launcher exited before the updater-setup-done marker (status=127)'
    ) &&
    output.includes('Cannot mount AppImage, please check your FUSE setup.') &&
    /^\/usr\/bin\/fusermount3?: mount failed: Permission denied\r?$/m.test(output) &&
    !output.includes('[startup]')
  ) {
    console.log(
      'FUSE mount unavailable (permission denied); trying original AppImage --appimage-extract-and-run in a fresh container.'
    )
    result = await launch(['-e', 'ORCA_STARTUP_APPIMAGE_EXTRACT_AND_RUN=1'])
    process.stdout.write(result.stdout)
    process.stderr.write(result.stderr)
  }
  if (result.status !== 0) {
    fail(`Desktop AppImage startup oracle failed with status ${result.status}`)
  }
}

function valueAfter(flag) {
  const index = args.indexOf(flag)
  return index === -1 ? null : (args[index + 1] ?? null)
}

function docker(dockerArgs, options = {}) {
  const result = spawnSync('docker', dockerArgs, {
    cwd: process.cwd(),
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024
  })
  if (result.error) {
    throw result.error
  }
  if (result.status !== 0 && !options.allowFailure) {
    process.stdout.write(result.stdout)
    process.stderr.write(result.stderr)
    fail(`docker ${dockerArgs[0]} failed with status ${result.status}`)
  }
  return result
}

function dockerAsync(dockerArgs) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn('docker', dockerArgs, {
      cwd: process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe']
    })
    const stdout = []
    const stderr = []
    child.stdout.on('data', (chunk) => stdout.push(chunk))
    child.stderr.on('data', (chunk) => stderr.push(chunk))
    child.once('error', rejectRun)
    child.once('close', (code) => {
      resolveRun({
        status: code ?? 1,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8')
      })
    })
  })
}

function fail(message) {
  console.error(message)
  process.exitCode = 1
  throw new Error(message)
}
