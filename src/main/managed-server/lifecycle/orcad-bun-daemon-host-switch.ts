/** Tells a host whether its Bun server also runs terminals on Bun; the server reads it at each daemon start. */
import {
  isOrcadBunDaemonOn,
  ORCAD_BUN_DAEMON_FAILURE_FILENAME,
  ORCAD_BUN_DAEMON_ON,
  ORCAD_BUN_DAEMON_SWITCH_FILENAME,
  parseOrcadBunDaemonFailure
} from '../../../shared/remote-runtime/orcad-distribution/orcad-bun-daemon-switch'
import type { EventProps } from '../../../shared/telemetry/telemetry-event-classification'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { linuxServerTerminalSelection } from '../../bun-runtime/linux-server-selection'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { removeRemoteFileCommand } from '../../ssh/remote-exec/ssh-remote-commands'
import { joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import { MAC_PROCESS_FACTS_SH } from '../host-state/mac-process-facts-shell'
import type { OrcadHostTarget } from '../install/orcad-host-transport'
import type { OrcadRemoteContext } from '../install/orcad-remote-context'
import {
  readBoundedOrcadRemoteRecord,
  writeAtomicOrcadRemoteRecord
} from '../install/orcad-remote-record-file'
import { ORCAD_INSTALL_MODEL } from '../install/remote-install-model'
import { RELAY_REMOTE_DIR } from '../install/remote-install-root'
import { computeRemoteInstallDir } from '../install/remote-versioned-install'

const MAX_RECORD_BYTES = 4096

type TerminalsEvent = Omit<
  Extract<EventProps<'ssh_host_server_runtime'>, { phase: 'terminals' }>,
  'phase'
>

/** Returns what runs the terminals now; a change applies to the daemon the server starts next. */
export async function syncBunDaemonSwitch(
  context: OrcadRemoteContext<OrcadHostTarget>,
  active: string
): Promise<TerminalsEvent | null> {
  const target = { ...context, conn: context.connection }
  const path = (filename: string): string =>
    joinRemotePath(context.host, context.remoteHome, RELAY_REMOTE_DIR, filename)
  const read = async (filename: string): Promise<string | null> => {
    const record = await readBoundedOrcadRemoteRecord(target, path(filename), MAX_RECORD_BYTES)
    return record.state === 'present' ? record.raw : null
  }
  const saved = await read(ORCAD_BUN_DAEMON_SWITCH_FILENAME)
  const selection = linuxServerTerminalSelection(context.serverTarget)
  if (selection === 'on' && !(saved && isOrcadBunDaemonOn(saved))) {
    await writeAtomicOrcadRemoteRecord(
      target,
      path(ORCAD_BUN_DAEMON_SWITCH_FILENAME),
      ORCAD_BUN_DAEMON_ON
    )
  } else if (selection === 'leave' && saved !== null) {
    await execCommand(
      context.connection,
      removeRemoteFileCommand(context.host, path(ORCAD_BUN_DAEMON_SWITCH_FILENAME))
    )
  }
  const running = await readRunningDaemon(context, active)
  if (!running) {
    return null
  }
  const failed = running.runtime === 'node' ? await read(ORCAD_BUN_DAEMON_FAILURE_FILENAME) : null
  const failure = failed ? parseOrcadBunDaemonFailure(failed)?.reason : undefined
  return { ...running, ...(failure ? { failure } : {}) }
}

/** The daemon the server named when it started; one started since then is left out. */
async function readRunningDaemon(
  context: OrcadRemoteContext<OrcadHostTarget>,
  active: string
): Promise<Omit<TerminalsEvent, 'failure'> | null> {
  const directory = computeRemoteInstallDir(ORCAD_INSTALL_MODEL, context.remoteHome, active)
  const isMac = context.host.os === 'darwin'
  const command = [
    `cd ${quotePosixShell(directory)} || exit 1;`,
    `p=$(sed -n 's/.*"terminalDaemon":{[^{}]*"pid":\\([0-9][0-9]*\\).*/\\1/p' .orcad-readiness | tail -n 1);`,
    `[ -n "$p" ] || exit 1; c=$(${isMac ? '/bin/ps -ww -o args= -p "$p"' : `tr '\\0' ' ' < "/proc/$p/cmdline"`});`,
    `case "$c" in *"--orca-internal-child daemon-entry"*) r=bun;; *daemon-entry.js*) r=node;; *) exit 1;; esac;`,
    ...(isMac
      ? [MAC_PROCESS_FACTS_SH, `echo "$r $m $u"`]
      : [
          `m=$(awk '/^Pss:/{print $2}' "/proc/$p/smaps_rollup"); [ -n "$m" ] || exit 1;`,
          `s=$(sed 's/^.*) //' "/proc/$p/stat" | cut -d' ' -f20); u=$(cut -d' ' -f1 /proc/uptime);`,
          `awk -v r="$r" -v m="$m" -v s="$s" -v u="$u" 'BEGIN{printf "%s %d %d\\n", r, m/1024, (u-s/100)/60}'`
        ])
  ].join(' ')
  const output = await execCommand(context.connection, command).catch(() => '')
  const match = /^(bun|node) (\d+) (\d+)$/u.exec(output.trim())
  return match
    ? {
        runtime: match[1] === 'bun' ? 'bun' : 'node',
        memory_mb: Number(match[2]),
        uptime_minutes: Number(match[3])
      }
    : null
}
