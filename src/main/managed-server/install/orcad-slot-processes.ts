/** Which POSIX slots still have a process running from them: a server, or a terminal daemon or host that outlived it. */
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { posixProcessArgsShellFunction } from './orcad-remote-host-support'
import {
  execCommand,
  isUnconfirmedSshCommandTermination
} from '../../ssh/remote-exec/remote-exec-command'
import { joinRemotePath, type RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import type { OrcadHostTransport } from './orcad-host-transport'

const DONE = 'ORCAD_SLOT_PROCESSES_DONE'

function slotProcessesCommand(
  host: RemoteHostPlatform,
  userDataDir: string,
  dirNames: readonly string[]
): string {
  const daemonDir = quotePosixShell(joinRemotePath(host, userDataDir, 'daemon'))
  return [
    `orcad_ddir=${daemonDir};`,
    posixProcessArgsShellFunction(),
    // A live daemon whose arguments cannot be read could run from any slot.
    'for orcad_df in "$orcad_ddir"/daemon-v*.pid "$orcad_ddir"/relay/daemon-v*.pid; do [ -f "$orcad_df" ] || continue;',
    '[ -r "$orcad_df" ] || exit 0;',
    'orcad_dp=$(sed -n -e \'s/.*"pid" *: *\\([0-9][0-9]*\\).*/\\1/p\' -e \'s/^\\([0-9][0-9]*\\)$/\\1/p\' "$orcad_df" | head -n 1);',
    '[ -n "$orcad_dp" ] || continue; kill -0 "$orcad_dp" 2>/dev/null || continue;',
    'orcad_args "$orcad_dp" >/dev/null || exit 0;',
    'done;',
    'if orcad_all=$(ps -ww -eo args= 2>/dev/null) && [ -n "$orcad_all" ]; then :;',
    'elif [ -r /proc/self/cmdline ]; then',
    'orcad_all=$(for orcad_p in /proc/[0-9]*; do tr "\\000" " " < "$orcad_p/cmdline" 2>/dev/null; echo; done);',
    'else exit 0; fi;',
    // The slashes are added here so this command's own arguments never match.
    `for orcad_n in ${dirNames.map(quotePosixShell).join(' ')}; do`,
    'case "$orcad_all" in *"/$orcad_n/"*) echo "IN_USE $orcad_n";; esac; done;',
    `echo ${DONE}`
  ].join(' ')
}

/** Null when any answer is missing, which keeps every slot. */
export async function slotsWithRunningProcesses(
  target: {
    conn: OrcadHostTransport
    host: RemoteHostPlatform
    userDataDir: string
    signal?: AbortSignal
  },
  dirNames: readonly string[]
): Promise<string[] | null> {
  try {
    const output = await execCommand(
      target.conn,
      slotProcessesCommand(target.host, target.userDataDir, dirNames),
      { signal: target.signal }
    )
    const lines = output.split('\n').map((line) => line.trim())
    return lines.includes(DONE) ? dirNames.filter((name) => lines.includes(`IN_USE ${name}`)) : null
  } catch (error) {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    return null
  }
}
