// Fetches the JIT helper the way the app does, from a local stand-in for the GitHub release.
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import {
  describeMacDaemonCopy,
  getMacDaemonBundleRoot,
  releaseMacDaemonCopy
} from '../../../../src/main/daemon/executable-host/macos/macos-daemon-bundle'
import { findReadyMacDaemonJitCopy } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-jit-copy'
import { removeUnusedMacDaemonJitCopies } from '../../../../src/main/daemon/executable-host/macos/macos-daemon-jit-install'
import { prestageDaemonJitRuntime } from '../../../../src/main/bun-runtime/daemon-jit-delivery'
import {
  fetchJitHelper,
  freshProfile,
  INSTALLED_VERSION,
  JIT_VERSION,
  launch,
  prepareCopy,
  profile,
  proveIdentity,
  publishAsset,
  quitApp,
  requests,
  stop
} from './launchd-proof-app'
import { startApp } from './launchd-one-strike-proof'
import { check, run } from './macos-process-inspection'

const RAN_MARKER = process.env.ORCA_PROOF_RAN_MARKER ?? ''

/** Every refused helper would create the marker file if any of its code ran. */
export async function proveTrust(): Promise<void> {
  for (const [asset, code] of [
    ['altered', 'signature_invalid'],
    ['altered-info', 'signature_invalid'],
    ['ad-hoc', 'signature_invalid'],
    ['older', 'signature_invalid'],
    ['not-jit', 'signature_invalid'],
    ['altered-nested-orca-terminal-host', 'signature_invalid'],
    ['altered-nested-orca-process-query', 'signature_invalid'],
    ['replaced-nested-orca-terminal-host', 'signature_invalid'],
    ['replaced-nested-orca-process-query', 'signature_invalid'],
    ['parent-path', 'unpack_failed'],
    ['absolute-path', 'unpack_failed'],
    ['symlink', 'unpack_failed']
  ] as const) {
    freshProfile(`trust-${asset}`)
    rmSync(RAN_MARKER, { force: true })
    const refusal = await fetchJitHelper(asset).then(
      () => 'accepted',
      (error: unknown) =>
        error instanceof Error && 'code' in error ? String(error.code) : String(error)
    )
    check(refusal === code, `${asset}: refused with ${refusal}`)
    check(!existsSync(RAN_MARKER), `${asset}: none of its code ran`)
    const left = readdirSync(getMacDaemonBundleRoot(profile.userData))
    check(left.length === 0, `${asset}: nothing is left behind (${left.join()})`)
  }
  check(!existsSync(`${RAN_MARKER}.escaped`), 'no archive wrote outside its folder')
  freshProfile('trust-control')
  const control = await fetchJitHelper('control').then(
    () => 'accepted',
    (error: unknown) => (error instanceof Error && 'code' in error ? String(error.code) : '')
  )
  check(control === 'self_check_failed', 'a properly signed helper gets as far as its self-check')
  check(existsSync(RAN_MARKER), 'and only then does its code run')
  freshProfile('trust-good')
  await fetchJitHelper('good')
  const root = getMacDaemonBundleRoot(profile.userData)
  const copy = await findReadyMacDaemonJitCopy(root, JIT_VERSION)
  check(copy, 'the real helper is accepted')
  const attributes = run('/usr/bin/xattr', ['-lr', copy ?? ''])
  check(!attributes.includes('com.apple.quarantine'), 'macOS did not quarantine it')
}

/** One update with the helper fetched ahead, then the update after that. */
export async function proveDelivery(): Promise<void> {
  freshProfile('delivery')
  const root = getMacDaemonBundleRoot(profile.userData)
  await publishAsset('good')
  await startApp(INSTALLED_VERSION)
  // The cold phase measures Node's first copy; here a slow runner must not decide the outcome.
  await prepareCopy('node')
  const old = await launch()
  await proveIdentity(old.session, 'node')
  await old.session.openShell('kept')
  const shellPid = await old.session.shell('kept', 'echo $PPID $$')
  const startedAt = performance.now()
  await prestageDaemonJitRuntime(JIT_VERSION)
  const copy = await findReadyMacDaemonJitCopy(root, JIT_VERSION)
  check(
    copy,
    `the next helper is ready ${Math.round(performance.now() - startedAt)} ms after the offer`
  )
  const asked = requests.length
  await prestageDaemonJitRuntime(JIT_VERSION)
  check(requests.length === asked, 'the second update event fetches nothing again')
  check(
    (await old.session.shell('kept', 'echo $PPID $$')) === shellPid,
    'the running daemon and its terminal are untouched'
  )
  old.session.release()

  await startApp(JIT_VERSION)
  const updated = await launch()
  await proveIdentity(updated.session, 'bun-jit')
  await updated.session.openShell('kept')
  check(
    (await updated.session.shell('kept', 'echo $PPID $$')) === shellPid,
    'the first start after the update runs on JIT and keeps the terminal'
  )
  const { execPath } = describeMacDaemonCopy(copy ?? '', 'bun-jit')
  releaseMacDaemonCopy(copy ?? '')
  await removeUnusedMacDaemonJitCopies(root, '1.0.2', 'on')
  check(existsSync(execPath), 'a copy that a live daemon runs from is not deleted')
  await stop(updated.session)
  await delay(500)
  await removeUnusedMacDaemonJitCopies(root, '1.0.2', 'on')
  check(!existsSync(execPath), 'it is deleted once nothing runs from it')
  quitApp()
}
