/** Moves an SSH host off a Bun server that keeps dying or stopped answering, onto the Node slot installed beside it. */
import {
  orcadRuntimePairOf,
  orcadSlotToRun
} from '../../../shared/remote-runtime/orcad-distribution/orcad-runtime-fallback'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { readOrcadActivationRecord } from '../activation/orcad-activation-record-store'
import { readOrcadActivationTransaction } from '../activation/orcad-activation-transaction-store'
import {
  orcadSlotDir,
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
import { canPairBunServer } from '../host-state/bun-server-host-support'
import { withReclaimableOrcadFence } from './orcad-managed-wake'
import { orcadStopFreedTheHost } from '../install/orcad-remote-process-control'
import { preflightInstalledOrcad } from '../install/orcad-remote-preflight'

const SILENT_FOR_MS = 2 * 60_000
// The readiness wait of a launch: a slow host may still be starting it.
const MAY_STILL_START_SECONDS = 180

/**
 * True once the record names the Node slot; the ordinary wake then starts it. False leaves the host as
 * it was: a Node server, no usable partner, or a Bun server still running that nobody showed to be stuck.
 */
export async function leaveFailedBunServer(
  options: OrcadSlotOptions,
  cause: { reason: string; silent: boolean }
): Promise<boolean> {
  if (!canPairBunServer(options.host)) {
    return false
  }
  const { active } = await readOrcadActivationRecord(options)
  const state = active ? await readOrcadRuntimeFallbackState(options) : null
  const pair = state && orcadRuntimePairOf(state, active)
  if (!pair) {
    return false
  }
  const bunDir = orcadSlotDir(options, pair.bun)
  const nodeDir = orcadSlotDir(options, pair.node)
  // Proved again now: this host may have changed since the pair was installed.
  await preflightInstalledOrcad({
    ...options,
    remoteInstallDir: nodeDir,
    fullVersion: pair.node,
    expectedRuntimeIdentity: { runtime: 'node', runtimeVersion: '*' }
  })
  const silentPid = cause.silent ? await silentBunServerPid(options, bunDir, nodeDir) : null
  if (cause.silent && silentPid === null) {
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
      const stopped =
        silentPid !== null
          ? orcadStopFreedTheHost(await stopOrcadSlotKillingStuckBun(options, bunDir, silentPid))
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
      return (await moveOrcadRecordToNode(options, noted.state, pair.bun)) !== null
    },
    () => false
  )
}

/** Asked on the host itself, so a slow or broken tunnel never counts as a stuck server; nor does a paused one.
 *  Silence counts only at the port it published itself: `options.port` may be one it never served. */
async function silentBunServerPid(
  options: OrcadSlotOptions,
  bunDir: string,
  nodeDir: string
): Promise<number | null> {
  const script = [
    `const http = require('node:http'); const fs = require('node:fs');`,
    `let silentFor = 0; let last = Date.now();`,
    `const done = (word) => { console.log(word); process.exit(0); };`,
    `const pid = fs.readFileSync(process.argv[1], 'utf8').trim();`,
    `const ownPort = () => { try { for (const line of fs.readFileSync(process.argv[2], 'utf8').split(String.fromCharCode(10))) {`,
    `try { const ready = JSON.parse(line); if (ready.type === 'orca_server_ready') return String(ready.health.pid) === pid ? Number(new URL(ready.boundEndpoint).port) : 0; } catch {} } } catch {} return 0; };`,
    `const port = ownPort(); if (!port) done('OTHER');`,
    options.host.os === 'darwin'
      ? // ps prints the age as [[days-]hours:]minutes:seconds.
        `const stuck = () => { try { const [state, age] = require('node:child_process').execFileSync('/bin/ps', ['-o', 'stat=,etime=', '-p', pid], { encoding: 'utf8' }).trim().split(/ +/u);` +
        `return !'TZ'.includes(state[0]) && age.split(/[-:]/u).reverse().reduce((sum, part, i) => sum + part * [1, 60, 3600, 86400][i], 0) >= ${MAY_STILL_START_SECONDS}; } catch { return false; } };`
      : `const stuck = () => { try { const stat = fs.readFileSync('/proc/' + pid + '/stat', 'utf8').replace(/^.*[)] /su, '').split(' ');` +
        `return !'TtZX'.includes(stat[0]) && Number(fs.readFileSync('/proc/uptime', 'utf8').split(' ')[0]) - stat[19] / 100 >= ${MAY_STILL_START_SECONDS}; } catch { return false; } };`,
    // Time the host itself slept through must not count as the server's silence.
    `const silentLongEnough = () => { const now = Date.now(); silentFor += Math.min(now - last, 20000); last = now; return silentFor >= ${SILENT_FOR_MS}; };`,
    `const ask = () => { if (!stuck()) done('OTHER');`,
    `const request = http.get({ host: '127.0.0.1', port, timeout: 15000 }, () => done('ANSWERED'));`,
    `request.on('timeout', () => request.destroy(new Error('silent')));`,
    `request.on('error', () => silentLongEnough() ? done(stuck() ? 'SILENT ' + pid : 'OTHER') : setTimeout(ask, 1000)); };`,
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
  return pid ? Number(pid) : null
}
