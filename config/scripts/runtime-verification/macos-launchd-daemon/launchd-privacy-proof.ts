import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  getMacDaemonBundleRoot,
  releaseMacDaemonCopy
} from '../../../../src/main/daemon/executable-host/macos/macos-daemon-bundle'
import { retireUnusedMacDaemonCopy } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-bundle-retirement'
import {
  freshProfile,
  launch,
  plantBrokenJitCopy,
  prepareCopy,
  profile,
  proveIdentity,
  report,
  selectRuntime,
  stop
} from './launchd-proof-app'
import { check, run } from './macos-process-inspection'

/** Helper bundles LaunchServices knows, by where they sit. */
function registeredHelpers(): string[] {
  const dump = run('/bin/sh', [
    '-c',
    '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -dump Bundle | grep "^path: .*/Orca Agents.app" || true'
  ])
  return dump
    .split('\n')
    .filter(Boolean)
    .map((line) => (line.includes('/daemon-host/macos/') ? 'daemon copy' : line))
}

/** What the privacy services logged about the helper, such as an access check or a Local Network lookup. */
function privacyLogBetween(startedAt: Date, endedAt = new Date()): string[] {
  const predicate =
    '(process == "tccd" OR process == "nehelper" OR process == "nesessionmanager") AND eventMessage CONTAINS "Orca Agents"'
  return run('/bin/sh', [
    '-c',
    `/usr/bin/log show --start @${Math.floor(startedAt.getTime() / 1000)} --end @${Math.ceil(endedAt.getTime() / 1000)} --info --debug --style compact --predicate '${predicate}' | grep "Orca Agents" || true`
  ])
    .split('\n')
    .filter(Boolean)
    .map((line) => line.slice(0, 2000))
}

/** Asks macOS for every decision as a terminal and as the app. */
export async function recordPrivacy(state: 'node' | 'bun-jit' | 'fallback'): Promise<void> {
  const probe = process.env.ORCA_PRIVACY_PROBE ?? ''
  freshProfile(`privacy-${state}`)
  selectRuntime(state === 'node' ? 'node' : 'bun-jit')
  const helpers: Record<string, string[]> = { before: registeredHelpers() }
  let firstRun: [Date, Date] | undefined
  if (state === 'fallback') {
    await plantBrokenJitCopy('exits')
    helpers.firstRun = registeredHelpers()
  } else {
    const startedAt = new Date()
    await prepareCopy(state)
    firstRun = [startedAt, new Date()]
    // The log is read in whole seconds, so nothing else may happen in the last one.
    await delay(1000)
    helpers.firstRun = registeredHelpers()
  }
  const { session } = await launch()
  helpers.daemon = registeredHelpers()
  await proveIdentity(session, state === 'bun-jit' ? 'bun-jit' : 'node')
  await session.openShell('privacy')
  await session.shell('privacy', 'ls "$HOME"')
  helpers.terminal = registeredHelpers()
  const answer = join(profile.userData, 'terminal.json')
  const askedAt = new Date()
  const status = await session.shell('privacy', `"${probe}" > "${answer}"; echo $?`)
  check(status === '0', `the terminal's probe ran (${status})`)
  if (process.env.ORCA_PROOF_EXTRA) {
    const extra = join(profile.userData, 'extra.txt')
    await session.shell(
      'privacy',
      `/bin/sh "${process.env.ORCA_PROOF_EXTRA}" > "${extra}" 2>&1; echo $?`
    )
    report.extra = readFileSync(extra, 'utf8').split('\n')
  }
  let asked = privacyLogBetween(askedAt)
  while (asked.length === 0 && Date.now() - askedAt.getTime() < 20_000) {
    await delay(1000)
    asked = privacyLogBetween(askedAt)
  }
  // The caller judges a late or missing entry, after the decisions below are recorded too.
  report.privacyLog = {
    daemonPid: session.pid,
    firstEntryMs: asked.length > 0 ? Date.now() - askedAt.getTime() : undefined,
    entries: asked.slice(0, 20),
    // Tells a silent log from privacy checks that name something else.
    otherEntries:
      asked.length > 0
        ? []
        : run('/bin/sh', [
            '-c',
            `/usr/bin/log show --start @${Math.floor(askedAt.getTime() / 1000)} --info --debug --style compact --predicate 'process == "tccd"' | cut -c1-600 | head -80`
          ]).split('\n')
  }
  // The log lags, so an empty first run means something only once a later entry is visible.
  report.firstRunPrivacyLog = firstRun ? privacyLogBetween(...firstRun) : undefined
  const askers = {
    terminal: JSON.parse(readFileSync(answer, 'utf8')),
    app: JSON.parse(execFileSync(probe, { encoding: 'utf8' }))
  }
  for (const [asker, { responsible }] of Object.entries(askers)) {
    const expected = asker === 'terminal' ? session.pid : process.pid
    check(
      responsible ===
        execFileSync('/bin/ps', ['-o', 'comm=', '-p', String(expected)], {
          encoding: 'utf8'
        }).trim(),
      `macOS holds ${asker === 'terminal' ? 'the daemon' : 'the app'} responsible for the ${asker} (${responsible})`
    )
  }
  report.askers = askers
  helpers.asked = registeredHelpers()
  const executable = askers.terminal.responsible
  await stop(session)
  const copy = dirname(dirname(dirname(dirname(dirname(executable)))))
  check(dirname(copy) === getMacDaemonBundleRoot(profile.userData), 'the terminal ran from a copy')
  releaseMacDaemonCopy(copy)
  await retireUnusedMacDaemonCopy(copy)
  helpers.retired = registeredHelpers()
  report.helpers = helpers
}
