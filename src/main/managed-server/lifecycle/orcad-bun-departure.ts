/** Moves an SSH host off a Bun server that keeps dying or stopped answering, onto the Node slot installed beside it. */
import {
  orcadRuntimePairOf,
  orcadSlotToRun
} from '#shared/remote-runtime/orcad-distribution/orcad-runtime-fallback'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { clearFenceOfGoneDesktop } from '../activation/orcad-activation-fence-hold'
import { readOrcadActivationRecord } from '../activation/orcad-activation-record-store'
import { readOrcadActivationTransaction } from '../activation/orcad-activation-transaction-store'
import {
  orcadSlotDir,
  slotLiveness,
  slotProvenStopped,
  type OrcadSlotOptions
} from '../activation/orcad-recovery-slot'
import { stopOrcadSlotKillingStuckBun } from '../activation/orcad-slot-stop'
import {
  moveOrcadRecordToNode,
  noteOrcadBunFailure,
  readOrcadRuntimeFallbackState
} from '../activation/orcad-runtime-fallback-store'
import { joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import { ORCAD_PID_FILENAME, ORCAD_READINESS_FILENAME } from '../install/orcad-remote-host-support'
import { orcadNodeSlotRuntimeCommand } from '../install/orcad-remote-runtime'
import { orcadLivenessProvenExited } from '../install/launch/orcad-remote-launch'
import { execOrcadRemote, readOrcadRemote } from '../install/orcad-remote-runtime-control'
import { withReclaimableOrcadFence } from './orcad-managed-wake'
import {
  orcadStopFreedTheHost,
  type OrcadStopOutcome
} from '../install/orcad-remote-process-control'
import { stopNeverReadyOrcadSlot } from '../activation/orcad-interrupted-start'
import { findHungUnpublishedServer } from './orcad-never-published-server'
import { preflightInstalledOrcad } from '../install/launch/orcad-remote-preflight'

const SILENT_FOR_MS = 2 * 60_000
// The readiness wait of a launch: a slow host may still be starting it.
const MAY_STILL_START_SECONDS = 180

/**
 * True once the record names the Node slot; the ordinary wake then starts it. False leaves the host as
 * it was: a Node server, no usable partner, or a Bun server still running that nobody showed to be stuck.
 */
export async function leaveFailedBunServer(
  options: OrcadSlotOptions,
  /** `hungStartOnly`: leaves a server that did get ready, however silent it is now. */
  cause: { reason: string; silent: boolean; hungStartOnly?: true }
): Promise<boolean> {
  if (options.host.os !== 'linux') {
    return false
  }
  const { active } = await readOrcadActivationRecord(options)
  const state = active ? await readOrcadRuntimeFallbackState(options) : null
  const pair = state && orcadRuntimePairOf(state, active)
  if (!pair) {
    return false
  }
  await clearFenceOfGoneDesktop(options)
  const bunDir = orcadSlotDir(options, pair.bun)
  const nodeDir = orcadSlotDir(options, pair.node)
  const stopHungStart =
    cause.hungStartOnly && active === pair.bun && (await stopOfHungStart(options, bunDir, nodeDir))
  if (cause.hungStartOnly && !stopHungStart) {
    return false
  }
  // Proved again now: this host may have changed since the pair was installed.
  await preflightInstalledOrcad({
    ...options,
    remoteInstallDir: nodeDir,
    fullVersion: pair.node,
    expectedRuntimeIdentity: { runtime: 'node', runtimeVersion: '*' }
  })
  const stopStuck =
    stopHungStart || (cause.silent ? await stopOfStuckBunServer(options, bunDir, nodeDir) : null)
  if (cause.silent && !stopStuck) {
    return false
  }
  return withReclaimableOrcadFence(
    options,
    async () => {
      if (
        (await readOrcadActivationRecord(options)).active !== pair.bun ||
        (await readOrcadActivationTransaction(options))
      ) {
        return false
      }
      const stopped = stopStuck
        ? orcadStopFreedTheHost(await stopStuck())
        : await slotProvenStopped(options, bunDir, [nodeDir])
      if (!stopped) {
        return false
      }
      const noted = await noteOrcadBunFailure(
        options,
        pair.bun,
        { kind: 'conclusive', reason: cause.reason },
        (error) => console.warn('[orcad] Could not save the host runtime choice:', error)
      )
      if (!noted || orcadSlotToRun(noted.state, pair.bun) !== pair.node) {
        return false
      }
      // A ready line from an earlier run would hide that this start is still owed.
      await execOrcadRemote(options, `rm -f ${readinessPath(options, pair.node)}`)
      return (await moveOrcadRecordToNode(options, noted.state, pair.bun)) !== null
    },
    () => false
  )
}

const readinessPath = (options: OrcadSlotOptions, version: string): string =>
  quotePosixShell(
    joinRemotePath(options.host, orcadSlotDir(options, version), ORCAD_READINESS_FILENAME)
  )

/**
 * The Node server a failed Bun server was replaced by, while it has never been ready: whoever moved the
 * host may be gone. Once it was ready, somebody or something ended it, so it stays stopped.
 */
export async function nodeServerStillOwed(options: OrcadSlotOptions): Promise<string | null> {
  const { active, rolledBackFrom } = await readOrcadActivationRecord(options)
  if (options.host.os !== 'linux' || !active || !rolledBackFrom) {
    return null
  }
  const state = await readOrcadRuntimeFallbackState(options)
  if (
    !state ||
    orcadSlotToRun(state, rolledBackFrom) !== active ||
    active === rolledBackFrom ||
    (await readOrcadActivationTransaction(options)) ||
    !orcadLivenessProvenExited(await slotLiveness(options, orcadSlotDir(options, active)))
  ) {
    return null
  }
  const ready = await readOrcadRemote(
    options,
    `f=${readinessPath(options, active)}; [ -e "$f" ] || { echo NEVER; exit 0; }; ` +
      `grep -aq orca_server_ready "$f"; case $? in 0) echo READY;; 1) echo NEVER;; *) exit 65;; esac`
  )
  return ready.trim() === 'NEVER' ? active : null
}

/** Asked on the host itself, so a slow or broken tunnel never counts as a stuck server; nor does a paused one.
 *  Silence counts only at the port it published itself: `options.port` may be one it never served. */
async function stopOfStuckBunServer(
  options: OrcadSlotOptions,
  bunDir: string,
  nodeDir: string
): Promise<(() => Promise<OrcadStopOutcome>) | null> {
  const script = [
    `const http = require('node:http'); const fs = require('node:fs');`,
    `const until = Date.now() + ${SILENT_FOR_MS};`,
    `const done = (word) => { console.log(word); process.exit(0); };`,
    `const pid = fs.readFileSync(process.argv[1], 'utf8').trim();`,
    `const ownPort = () => { try { for (const line of fs.readFileSync(process.argv[2], 'utf8').split(String.fromCharCode(10))) {`,
    `try { const ready = JSON.parse(line); if (ready.type === 'orca_server_ready') return String(ready.health.pid) === pid ? Number(new URL(ready.boundEndpoint).port) : 0; } catch {} } } catch {} return 0; };`,
    `const port = ownPort(); if (!port) done('NO PORT');`,
    `const stuck = () => { try { const stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8').replace(/^.*[)] /su, '').split(' ');`,
    `return !'TtZX'.includes(stat[0]) && Number(fs.readFileSync('/proc/uptime', 'utf8').split(' ')[0]) - stat[19] / 100 >= ${MAY_STILL_START_SECONDS}; } catch { return false; } };`,
    `const ask = () => { if (!stuck()) done('OTHER');`,
    `const request = http.get({ host: '127.0.0.1', port, timeout: 15000 }, () => done('ANSWERED'));`,
    `request.on('timeout', () => request.destroy(new Error('silent')));`,
    `request.on('error', () => Date.now() >= until ? done(stuck() ? 'SILENT ' + pid : 'OTHER') : setTimeout(ask, 1000)); };`,
    `ask();`
  ].join(' ')
  const files = [ORCAD_PID_FILENAME, ORCAD_READINESS_FILENAME]
    .map((name) => quotePosixShell(joinRemotePath(options.host, bunDir, name)))
    .join(' ')
  const output = await execCommand(
    options.conn,
    `${orcadNodeSlotRuntimeCommand(options.host, nodeDir)}"$orcad_runtime" -e ${quotePosixShell(script)} ${files}`,
    { signal: options.signal, timeoutMs: SILENT_FOR_MS + 45_000 }
  )
  const pid = /^SILENT (\d+)$/u.exec(output.trim())?.[1]
  if (pid) {
    return () => stopOrcadSlotKillingStuckBun(options, bunDir, Number(pid))
  }
  return output.trim() === 'NO PORT' ? stopOfHungStart(options, bunDir, nodeDir) : null
}

async function stopOfHungStart(
  options: OrcadSlotOptions,
  bunDir: string,
  nodeDir: string
): Promise<(() => Promise<OrcadStopOutcome>) | null> {
  const hung = await findHungUnpublishedServer(options, bunDir, nodeDir, MAY_STILL_START_SECONDS)
  return hung && (() => stopNeverReadyOrcadSlot(options, bunDir, hung))
}
