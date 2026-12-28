/** Puts the Bun server beside a host's serving Node one after a connect; a later connect switches to it. */
import type { EventProps } from '../../../shared/telemetry/telemetry-event-classification'
import {
  mayMoveOrcadToBun,
  mayRunOrcadOnBun
} from '../../../shared/remote-runtime/orcad-distribution/orcad-runtime-fallback'
import { ORCAD_MANAGED_REMOTE_PORT } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  downloadBunLinuxServer,
  findBunLinuxServer,
  removeBunLinuxServer,
  type BunLinuxServer
} from '../../orcad/bun-linux-server/bun-linux-server-delivery'
import {
  isBunLinuxServerTarget,
  type BunLinuxServerTarget
} from '../../orcad/bun-linux-server/bun-linux-server-target'
import { linuxServerSelection } from '../../bun-runtime/linux-server-selection'
import { BunAotDownloadError } from '../../bun-runtime/bun-aot-runtime-stream'
import { execCommand, isSshCommandExitError } from '../../ssh/remote-exec/remote-exec-command'
import { track } from '../../telemetry/client'
import {
  readOrcadRuntimeFallbackState,
  recordOrcadRuntimePair
} from '../activation/orcad-runtime-fallback-store'
import { readBunServerHostVerdict } from '../host-state/bun-server-host-support'
import { MAC_PROCESS_FACTS_SH } from '../host-state/mac-process-facts-shell'
import { dfAvailableKb } from '../host-state/remote-filesystem-space'
import {
  PACKED_SLOT_MISMATCH_EXIT,
  PACKED_SLOT_REFUSED_EXIT
} from '../install/orcad-packed-slot-upload'
import type { OrcadRemoteContext } from '../install/orcad-remote-context'
import { remoteFreeSpaceProbeCommand } from '../install/remote-install-out-of-space'
import { ORCAD_INSTALL_MODEL } from '../install/remote-install-model'
import { computeRemoteInstallDir } from '../install/remote-versioned-install'
import { installOrcadSlot } from './orcad-bun-deploy'
import { syncBunDaemonSwitch } from './orcad-bun-daemon-host-switch'
import { isBunSlotInstalled } from './orcad-bun-offer'
import { bundledManagedOrcadVersion } from './orcad-managed-auto-update'
import { isWslOrcadHostTarget, type OrcadHostTarget } from '../install/orcad-host-transport'
import { managedOrcadSlot } from './orcad-managed-runtime-context'
import { withReclaimableOrcadFence } from './orcad-managed-wake'

/** Stays free on the host after the install, for its user and for the state copy an update makes. */
const HOST_RESERVE_KB = 2 * 1024 * 1024

type RuntimeEvent = EventProps<'ssh_host_server_runtime'>
type SkipReason = Extract<RuntimeEvent, { phase: 'skipped' }>['reason']

const running = new Set<string>()
/** One upload try per host and app start: an install that fails would likely fail, and cost, the same again. */
const failedUploads = new Set<string>()
const reported = new Set<string>()

type HostContext = OrcadRemoteContext<OrcadHostTarget>

export type BunServerHost = {
  environmentId: string
  /** Opened outside the host's action queue: an upload must not hold up updates or a reconnect. */
  withContext: (run: (context: HostContext) => Promise<void>) => Promise<void>
  /** A WSL distro's disk is a file on a Windows drive, which can be the fuller of the two. */
  readBackingDiskFreeKb?: () => Promise<number | null>
}

export function prepareBunServerInBackground(host: BunServerHost): void {
  const { environmentId } = host
  if (running.has(environmentId)) {
    return
  }
  running.add(environmentId)
  void host
    .withContext((context) => prepare(host, context))
    .catch((error: unknown) => console.warn('[orcad] Bun server not prepared:', error))
    .finally(() => running.delete(environmentId))
}

async function prepare(host: BunServerHost, context: HostContext): Promise<void> {
  const { environmentId } = host
  const { serverTarget } = context
  const { active } = context.activationRecord
  if (
    !active ||
    !isBunLinuxServerTarget(serverTarget) ||
    linuxServerSelection(serverTarget) !== 'on' ||
    // Not tried in an arm64 distro yet.
    (isWslOrcadHostTarget(context.target) && serverTarget !== 'linux-x64-glibc')
  ) {
    return
  }
  await reportServing(context, environmentId, active)
  const terminals = await syncBunDaemonSwitch(context, active)
  if (terminals) {
    trackOnce(environmentId, { ...hostKind(context), phase: 'terminals', ...terminals })
  }
  // Only beside this app version's Node server, which is its way back and unpacks it.
  if (active !== (await bundledManagedOrcadVersion(context.serverTarget))) {
    return
  }
  const verdict = await readBunServerHostVerdict(context.connection, serverTarget)
  if (verdict === 'unknown') {
    return
  }
  const reason =
    verdict === 'tested'
      ? await installBeside(host, context, serverTarget, active)
      : 'host_not_tested'
  if (reason) {
    console.warn(`[orcad] ${context.target.label} keeps its Node server: ${reason}`)
    trackOnce(environmentId, { ...hostKind(context), phase: 'skipped', reason })
  }
}

async function installBeside(
  host: BunServerHost,
  context: HostContext,
  serverTarget: BunLinuxServerTarget,
  nodeVersion: string
): Promise<SkipReason | null> {
  const target = { ...context, conn: context.connection }
  const state = await readOrcadRuntimeFallbackState(target)
  if (!state) {
    return 'host_record_unreadable'
  }
  let server = await findBunLinuxServer(serverTarget)
  if (!server) {
    const startedAt = Date.now()
    try {
      const download = downloadBunLinuxServer(serverTarget)
      if (!download) {
        return null
      }
      const { downloadedBytes } = await download
      trackOnce(serverTarget, {
        ...hostArch(context),
        phase: 'downloaded',
        duration_ms: Date.now() - startedAt,
        bytes: downloadedBytes
      })
    } catch (error) {
      const code = error instanceof BunAotDownloadError ? error.code : null
      if (code === 'aborted') {
        return null
      }
      if (error instanceof BunAotDownloadError && error.httpStatus === 404) {
        return 'not_published'
      }
      console.warn('[orcad] Bun server download failed:', error)
      return code === 'no_space' ? 'download_no_space' : 'download_failed'
    }
    server = await findBunLinuxServer(serverTarget)
  }
  if (!server || linuxServerSelection(serverTarget) !== 'on') {
    return null
  }
  if (!mayRunOrcadOnBun(state, server.bunVersion)) {
    return 'failed_on_host'
  }
  if (!mayMoveOrcadToBun(state, { bun: server.version, bunRuntime: server.bunVersion })) {
    return 'moved_to_node'
  }
  if (await isBunSlotInstalled(target, serverTarget, server.version)) {
    return null
  }
  if (failedUploads.has(context.target.id)) {
    return 'install_failed'
  }
  const remoteInstallDir = computeRemoteInstallDir(
    ORCAD_INSTALL_MODEL,
    context.remoteHome,
    server.version
  )
  const neededKb = server.packed.unpackedBytes / 1024 + HOST_RESERVE_KB
  const probe = remoteFreeSpaceProbeCommand(remoteInstallDir)
  const disks = [dfAvailableKb(await execCommand(context.connection, probe))]
  if (host.readBackingDiskFreeKb) {
    disks.push(await host.readBackingDiskFreeKb())
  }
  if (disks.some((freeKb) => freeKb === null || freeKb < neededKb)) {
    return disks.includes(null) ? 'disk_unknown' : 'low_disk'
  }
  return await upload(context, serverTarget, server, nodeVersion)
}

async function upload(
  context: HostContext,
  serverTarget: BunLinuxServerTarget,
  server: BunLinuxServer,
  nodeVersion: string
): Promise<SkipReason | null> {
  const startedAt = Date.now()
  try {
    await installOrcadSlot(
      {
        conn: context.connection,
        host: context.host,
        remoteHome: context.remoteHome,
        target: serverTarget,
        localOrcadDir: server.slotDir,
        localWslHost: isWslOrcadHostTarget(context.target),
        packed: {
          slot: server.packed,
          onThisMachine: isWslOrcadHostTarget(context.target),
          nodeSlotDir: computeRemoteInstallDir(ORCAD_INSTALL_MODEL, context.remoteHome, nodeVersion)
        }
      },
      server.version
    )
    // Known as a pair from here on, or another desktop's cleanup would delete the slot before the switch.
    const slot = managedOrcadSlot(context, ORCAD_MANAGED_REMOTE_PORT)
    const pair = { bun: server.version, node: nodeVersion, bunRuntime: server.bunVersion }
    await withReclaimableOrcadFence(
      slot,
      () => recordOrcadRuntimePair(slot, pair),
      () => false
    )
  } catch (error) {
    // A dropped connection says nothing about the host, so only its own refusal counts.
    if (isSshCommandExitError(error) && !mayBeStoppedDistro(context, error.exitCode)) {
      failedUploads.add(context.target.id)
      if (error.exitCode === PACKED_SLOT_MISMATCH_EXIT) {
        await removeBunLinuxServer(serverTarget)
      }
    }
    console.warn('[orcad] Bun server upload failed:', error)
    return 'install_failed'
  }
  trackOnce(context.target.id, {
    ...hostKind(context),
    phase: 'installed',
    duration_ms: Date.now() - startedAt,
    bytes: server.packed.packedBytes
  })
  return null
}

// Stopping a distro ends its commands with exit 1, like a failure would.
const mayBeStoppedDistro = ({ target }: HostContext, exitCode: number): boolean =>
  isWslOrcadHostTarget(target) &&
  exitCode !== PACKED_SLOT_REFUSED_EXIT &&
  exitCode !== PACKED_SLOT_MISMATCH_EXIT

const hostArch = ({ serverTarget }: HostContext): { host?: 'mac'; arch?: 'arm64' } => ({
  ...(serverTarget.startsWith('darwin-') ? { host: 'mac' } : {}),
  ...(serverTarget.includes('-arm64') ? { arch: 'arm64' } : {})
})

const hostKind = (context: HostContext): { host?: 'wsl' | 'mac'; arch?: 'arm64' } => ({
  ...hostArch(context),
  ...(isWslOrcadHostTarget(context.target) ? { host: 'wsl' } : {})
})

function trackOnce(scope: string, event: RuntimeEvent): void {
  const key = `${scope}\0${event.phase}\0${'runtime' in event ? event.runtime : 'reason' in event ? event.reason : ''}`
  if (!reported.has(key)) {
    reported.add(key)
    track('ssh_host_server_runtime', event)
  }
}

/** The ready line is the last thing a server writes to its readiness file, so its time dates the start. */
async function reportServing(
  context: HostContext,
  environmentId: string,
  active: string
): Promise<void> {
  const dir = computeRemoteInstallDir(ORCAD_INSTALL_MODEL, context.remoteHome, active)
  if (context.host.os === 'darwin') {
    await reportMacServing(context, environmentId, dir)
    return
  }
  const command = [
    `cd ${quotePosixShell(dir)} || exit 1; [ -x ./orcad ] && r=bun || r=node; p=$(cat .orcad-pid) || exit 1;`,
    `m=$(awk '/^(Pss|SwapPss):/{s+=$2} /^(Pss_Anon|SwapPss):/{a+=$2} END{if(s)print int(s/1024), int(a/1024)}' "/proc/$p/smaps_rollup"); [ -n "$m" ] || exit 1; s=$(sed 's/^.*) //' "/proc/$p/stat" | cut -d' ' -f20);`,
    `u=$(cut -d' ' -f1 /proc/uptime); n=$(date +%s.%N); w=$(stat -c %.Y .orcad-readiness);`,
    `awk -v r="$r" -v m="$m" -v s="$s" -v u="$u" -v n="$n" -v w="$w" 'BEGIN{up=u-s/100; printf "%s %s %d %d\\n", r, m, (up-(n-w))*1000, up/60}'`
  ].join(' ')
  const output = await execCommand(context.connection, command).catch(() => '')
  const match = /^(bun|node) (\d+) (\d+) (\d+) (\d+)$/u.exec(output.trim())
  if (match) {
    trackOnce(environmentId, {
      ...hostKind(context),
      phase: 'serving',
      runtime: match[1] === 'bun' ? 'bun' : 'node',
      memory_mb: Number(match[2]),
      private_memory_mb: Number(match[3]),
      start_ms: Number(match[4]),
      uptime_minutes: Number(match[5])
    })
  }
}

/** The launch writes the PID file as the server starts, so the two files' times give how long the start took. */
async function reportMacServing(
  context: HostContext,
  environmentId: string,
  dir: string
): Promise<void> {
  const command = [
    `cd ${quotePosixShell(dir)} || exit 1; [ -x ./orcad ] && r=bun || r=node; p=$(cat .orcad-pid) || exit 1;`,
    MAC_PROCESS_FACTS_SH,
    `s=$(/usr/bin/stat -f %Fm .orcad-pid .orcad-readiness | awk 'NR==1{a=$1} NR==2{printf "%d", ($1-a)*1000}');`,
    `echo "$r $m $s $u"`
  ].join(' ')
  const output = await execCommand(context.connection, command).catch(() => '')
  const match = /^(bun|node) (\d+) (-?\d+) (\d+)$/u.exec(output.trim())
  if (match) {
    trackOnce(environmentId, {
      ...hostKind(context),
      phase: 'serving',
      runtime: match[1] === 'bun' ? 'bun' : 'node',
      private_memory_mb: Number(match[2]),
      ...(Number(match[3]) > 0 ? { start_ms: Number(match[3]) } : {}),
      uptime_minutes: Number(match[4])
    })
  }
}
