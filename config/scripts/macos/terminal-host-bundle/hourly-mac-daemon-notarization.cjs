// Notarizes an hourly's app and its Bun terminal daemon in one submission, because Apple asks for at most 75 a day.
// Whatever goes wrong with the daemon, the app is notarized alone, as electron-builder does it.
const { execFile } = require('node:child_process')
const { appendFileSync, existsSync, mkdirSync, rmSync, writeFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const { join } = require('node:path')
const { promisify } = require('node:util')
const jitHost = require('./macos-daemon-jit-host-bundle.cjs')
const { MAC_TERMINAL_HOST_NAME } = require('./macos-terminal-host-bundle.cjs')

const runFile = promisify(execFile)
const STEP_TIMEOUT_MS = 120_000

/** Shows on the hourly's run page, because the hourly itself still succeeds. */
function warnNoHourlyMacDaemon(arch, reason) {
  const message = `This hourly gets no Bun terminal daemon for ${arch}: ${reason}`.replace(
    /\s+/g,
    ' '
  )
  console.warn(`::warning title=No Bun terminal daemon::${message}`)
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `- ${message}\n`)
  }
}

const attemptMarker = (outDir) => join(outDir, 'attempted')

/** The compiled daemon to notarize with the app; null on a repeated attempt, which uses the app alone. */
function pendingHourlyMacDaemon(env = process.env) {
  const runtimePath = env.ORCA_HOURLY_MAC_DAEMON_RUNTIME
  const outDir = env.ORCA_HOURLY_MAC_DAEMON_OUT
  return runtimePath && outDir && !existsSync(attemptMarker(outDir))
    ? { runtimePath, outDir }
    : null
}

const run = (program, args, options = {}) =>
  runFile(program, args, { timeout: STEP_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024, ...options })

const appleTools = {
  async zipTogether(appPath, bundle, scratch) {
    const together = join(scratch, 'together')
    const archive = join(scratch, 'together.zip')
    mkdirSync(together, { recursive: true })
    await run('/bin/cp', ['-Rc', appPath, bundle, together])
    await run('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', together, archive])
    return archive
  },
  /** Waits as long as Apple takes, like the app's own submission. Never reports the arguments: they hold the password. */
  async submit(archive, { appleId, appleIdPassword, teamId }) {
    const { stdout } = await runFile('/usr/bin/xcrun', [
      'notarytool',
      'submit',
      archive,
      '--apple-id',
      appleId,
      '--password',
      appleIdPassword,
      '--team-id',
      teamId,
      '--wait',
      '--output-format',
      'json'
    ]).catch((error) => ({ stdout: error.stdout ?? '' }))
    try {
      const { id, status } = JSON.parse(stdout)
      return { id, status }
    } catch {
      return { status: 'no answer' }
    }
  },
  staple: (bundle) => run('/usr/bin/xcrun', ['stapler', 'staple', bundle]),
  async verifyNotarized(bundle) {
    await run('/usr/bin/codesign', ['--verify', '--strict', '-R', '=notarized', bundle])
    await run('/usr/bin/xcrun', ['stapler', 'validate', bundle])
  }
}

async function notarizeAppAlone(appPath, credentials) {
  const builder = createRequire(require.resolve('electron-builder'))
  const { notarize } = createRequire(builder.resolve('app-builder-lib'))('@electron/notarize')
  await notarize({ appPath, ...credentials })
}

/** Resolves to whether the daemon was notarized too. Rejects only when the app itself could not be. */
async function notarizeHourlyWithMacDaemon({
  appPath,
  arch,
  runtimePath,
  outDir,
  entitlementsPath,
  expectedTeamId,
  credentials,
  signCode,
  host = jitHost,
  tools = appleTools,
  notarizeApp = notarizeAppAlone
}) {
  const nodeHelper = join(appPath, 'Contents', 'Helpers', `${MAC_TERMINAL_HOST_NAME}.app`)
  const bundle = join(outDir, `${MAC_TERMINAL_HOST_NAME}.app`)
  const archive = join(outDir, 'helper.tar')
  const verify = () => host.verifyMacDaemonJitHost({ nodeHelper, bundle, arch, expectedTeamId })
  let isAppNotarized = false
  try {
    mkdirSync(outDir, { recursive: true })
    writeFileSync(attemptMarker(outDir), '')
    await host.buildMacDaemonJitHost({
      nodeHelper,
      runtimePath,
      bundle,
      entitlementsPath,
      signCode
    })
    verify()
    const together = await tools.zipTogether(appPath, bundle, outDir)
    const { id, status } = await tools.submit(together, credentials)
    if (status !== 'Accepted') {
      throw new Error(`Apple answered ${status} to submission ${id}`)
    }
    await tools.staple(appPath)
    isAppNotarized = true
    await tools.staple(bundle)
    verify()
    await tools.verifyNotarized(bundle)
    host.archiveMacDaemonJitHost(bundle, archive)
    console.log('[hourly-mac-daemon] The app and the daemon were notarized in one submission.')
    return true
  } catch (error) {
    rmSync(archive, { force: true })
    warnNoHourlyMacDaemon(arch, error.message)
  } finally {
    rmSync(join(outDir, 'together'), { recursive: true, force: true })
    rmSync(join(outDir, 'together.zip'), { force: true })
  }
  if (!isAppNotarized) {
    await notarizeApp(appPath, credentials)
  }
  return false
}

module.exports = { notarizeHourlyWithMacDaemon, pendingHourlyMacDaemon, warnNoHourlyMacDaemon }
