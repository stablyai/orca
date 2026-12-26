/** Puts the Bun server beside a host's serving Node one after a connect; a later connect switches to it. */
import type { EventProps } from '../../../shared/telemetry/telemetry-event-classification'
import {
  mayMoveOrcadToBun,
  mayRunOrcadOnBun
} from '../../../shared/remote-runtime/orcad-distribution/orcad-runtime-fallback'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  BUN_LINUX_SERVER_TARGET,
  downloadBunLinuxServer,
  findBunLinuxServer,
  removeBunLinuxServer,
  type BunLinuxServer
} from '../../orcad/bun-linux-server/bun-linux-server-delivery'
import { linuxServerSelection } from '../../bun-runtime/linux-server-selection'
import { BunAotDownloadError } from '../../bun-runtime/bun-aot-runtime-stream'
import { execCommand, isSshCommandExitError } from '../../ssh/remote-exec/remote-exec-command'
import { track } from '../../telemetry/client'
import { readOrcadRuntimeFallbackState } from '../activation/orcad-runtime-fallback-store'
import { dfAvailableKb } from '../host-state/remote-filesystem-space'
import { PACKED_SLOT_MISMATCH_EXIT } from '../install/orcad-packed-slot-upload'
import type { OrcadRemoteContext } from '../install/orcad-remote-context'
import { remoteFreeSpaceProbeCommand } from '../install/remote-install-out-of-space'
import { ORCAD_INSTALL_MODEL } from '../install/remote-install-model'
import { computeRemoteInstallDir } from '../install/remote-versioned-install'
import { installOrcadSlot } from './orcad-bun-deploy'
import { syncBunDaemonSwitch } from './orcad-bun-daemon-host-switch'
import { isBunSlotInstalled } from './orcad-bun-offer'
import { bundledManagedOrcadVersion } from './orcad-managed-auto-update'
import {
  requireManagedOrcadEnvironment,
  resolveLinkedOrcadContext
} from './orcad-managed-runtime-context'

/** Stays free on the host after the install, for its user and for the state copy an update makes. */
const HOST_RESERVE_KB = 2 * 1024 * 1024

type RuntimeEvent = EventProps<'ssh_host_server_runtime'>
type SkipReason = Extract<RuntimeEvent, { phase: 'skipped' }>['reason']

const running = new Set<string>()
/** One upload try per host and app start: an install that fails would likely fail, and cost, the same again. */
const failedUploads = new Set<string>()
const reported = new Set<string>()

export function prepareBunServerInBackground(userDataPath: string, environmentId: string): void {
  if (running.has(environmentId)) {
    return
  }
  running.add(environmentId)
  void prepare(userDataPath, environmentId)
    .catch((error: unknown) => console.warn('[orcad] Bun server not prepared:', error))
    .finally(() => running.delete(environmentId))
}

/** Reads the host outside its action queue: an upload must not hold up updates or a reconnect. */
async function prepare(userDataPath: string, environmentId: string): Promise<void> {
  const { environment, deployment } = await requireManagedOrcadEnvironment(
    userDataPath,
    environmentId
  )
  const context = await resolveLinkedOrcadContext(environment, deployment)
  const { active } = context.activationRecord
  if (context.serverTarget !== BUN_LINUX_SERVER_TARGET || !active) {
    return
  }
  await reportServing(context, environmentId, active)
  const terminals = await syncBunDaemonSwitch(context, active)
  if (terminals) {
    trackOnce(environmentId, { phase: 'terminals', ...terminals })
  }
  // Only beside this app version's Node server, which is its way back and unpacks it.
  if (active !== (await bundledManagedOrcadVersion(context.serverTarget))) {
    return
  }
  const reason = await installBeside(context, active)
  if (reason) {
    console.warn(`[orcad] ${context.target.label} keeps its Node server: ${reason}`)
    trackOnce(environmentId, { phase: 'skipped', reason })
  }
}

async function installBeside(
  context: OrcadRemoteContext,
  nodeVersion: string
): Promise<SkipReason | null> {
  const target = { ...context, conn: context.connection }
  const state = await readOrcadRuntimeFallbackState(target)
  if (!state) {
    return 'host_record_unreadable'
  }
  let server = await findBunLinuxServer()
  if (!server) {
    const startedAt = Date.now()
    try {
      const download = downloadBunLinuxServer()
      if (!download) {
        return null
      }
      const { downloadedBytes } = await download
      trackOnce('desktop', {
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
    server = await findBunLinuxServer()
  }
  if (!server || linuxServerSelection() !== 'on') {
    return null
  }
  if (!mayRunOrcadOnBun(state, server.bunVersion)) {
    return 'failed_on_host'
  }
  if (!mayMoveOrcadToBun(state, { bun: server.version, bunRuntime: server.bunVersion })) {
    return 'moved_to_node'
  }
  if (await isBunSlotInstalled(target, server.version)) {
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
  const freeKb = dfAvailableKb(
    await execCommand(context.connection, remoteFreeSpaceProbeCommand(remoteInstallDir))
  )
  if (freeKb === null || freeKb < server.packed.unpackedBytes / 1024 + HOST_RESERVE_KB) {
    return freeKb === null ? 'disk_unknown' : 'low_disk'
  }
  return await upload(context, server, nodeVersion)
}

async function upload(
  context: OrcadRemoteContext,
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
        target: context.serverTarget,
        localOrcadDir: server.slotDir,
        packed: {
          slot: server.packed,
          nodeSlotDir: computeRemoteInstallDir(ORCAD_INSTALL_MODEL, context.remoteHome, nodeVersion)
        }
      },
      server.version
    )
  } catch (error) {
    // A dropped connection says nothing about the host, so only its own refusal counts.
    if (isSshCommandExitError(error)) {
      failedUploads.add(context.target.id)
      if (error.exitCode === PACKED_SLOT_MISMATCH_EXIT) {
        await removeBunLinuxServer()
      }
    }
    console.warn('[orcad] Bun server upload failed:', error)
    return 'install_failed'
  }
  trackOnce(context.target.id, {
    phase: 'installed',
    duration_ms: Date.now() - startedAt,
    bytes: server.packed.packedBytes
  })
  return null
}

function trackOnce(scope: string, event: RuntimeEvent): void {
  const key = `${scope}\0${event.phase}\0${'runtime' in event ? event.runtime : 'reason' in event ? event.reason : ''}`
  if (!reported.has(key)) {
    reported.add(key)
    track('ssh_host_server_runtime', event)
  }
}

/** The ready line is the last thing a server writes to its readiness file, so its time dates the start. */
async function reportServing(
  context: OrcadRemoteContext,
  environmentId: string,
  active: string
): Promise<void> {
  const dir = computeRemoteInstallDir(ORCAD_INSTALL_MODEL, context.remoteHome, active)
  const command = [
    `cd ${quotePosixShell(dir)} || exit 1; [ -x ./orcad ] && r=bun || r=node; p=$(cat .orcad-pid) || exit 1;`,
    `m=$(awk '/^(Pss|SwapPss):/{s+=$2} END{if(s)print s}' "/proc/$p/smaps_rollup"); [ -n "$m" ] || exit 1; s=$(sed 's/^.*) //' "/proc/$p/stat" | cut -d' ' -f20);`,
    `u=$(cut -d' ' -f1 /proc/uptime); n=$(date +%s.%N); w=$(stat -c %.Y .orcad-readiness);`,
    `awk -v r="$r" -v m="$m" -v s="$s" -v u="$u" -v n="$n" -v w="$w" 'BEGIN{up=u-s/100; printf "%s %d %d %d\\n", r, m/1024, (up-(n-w))*1000, up/60}'`
  ].join(' ')
  const output = await execCommand(context.connection, command).catch(() => '')
  const match = /^(bun|node) (\d+) (\d+) (\d+)$/u.exec(output.trim())
  if (match) {
    trackOnce(environmentId, {
      phase: 'serving',
      runtime: match[1] === 'bun' ? 'bun' : 'node',
      memory_mb: Number(match[2]),
      start_ms: Number(match[3]),
      uptime_minutes: Number(match[4])
    })
  }
}
