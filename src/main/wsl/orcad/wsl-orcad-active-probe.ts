/**
 * WSL reads an active slot's pid and launch facts in the same command as its liveness and
 * readiness, which are judged exactly as `probeActiveOrcadReadiness` judges them.
 */
import type { OrcadHostTarget } from '../../managed-server/install/orcad-host-transport'
import type { OrcadRemoteContext } from '../../managed-server/install/orcad-remote-context'
import { readOrcadRemote } from '../../managed-server/install/orcad-remote-runtime-control'
import { ORCAD_PID_FILENAME } from '../../managed-server/install/orcad-remote-host-support'
import { managedOrcadInstallDir } from '../../managed-server/lifecycle/orcad-managed-runtime-context'
import {
  activeOrcadReadinessFromOutput,
  assertActiveOrcadLive,
  orcadActiveProbeCommand,
  orcadActiveProbeSections
} from '../../managed-server/activation/orcad-active-readiness'
import type { ServeReadiness } from '../../server/serve-readiness'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  ORCAD_WSL_DISTRO_GUID_ENV,
  ORCAD_WSL_HOST_ENV
} from '../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'

const WSL_HOST_LAUNCH = '__ORCA_WSL_HOST_LAUNCH__'
const OTHER_LAUNCH = '__ORCA_OTHER_LAUNCH__'

/**
 * How the serving orcad was started: by a WSL host (it carries the marker), some other way
 * (usually an SSH host pointed at the distro, #43632), or unknown when its environment is unreadable.
 */
export type WslOrcadLaunchMode = 'wsl-host' | 'other' | 'unknown'

export type WslOrcadLaunchFacts = {
  mode: WslOrcadLaunchMode
  /** The distro registration a WSL host's launch named; null when it named none. */
  distroGuid: string | null
}

type WslContext = OrcadRemoteContext<OrcadHostTarget>

function pidFile(context: WslContext, fullVersion: string): string {
  return quotePosixShell(
    joinRemotePath(context.host, managedOrcadInstallDir(context, fullVersion), ORCAD_PID_FILENAME)
  )
}

function pidCommand(context: WslContext, fullVersion: string): string {
  return `cat ${pidFile(context, fullVersion)} 2>/dev/null || true`
}

/**
 * The readiness file says nothing of the launch, so read the process's own environment. An
 * unreadable or empty one (another user's process, a kernel thread) prints nothing: unknown.
 */
function launchModeCommand(context: WslContext, fullVersion: string): string {
  return (
    `orcad_lp=$(cat ${pidFile(context, fullVersion)} 2>/dev/null); case "$orcad_lp" in "" | *[!0-9]*) ;; ` +
    `*) orcad_le=$(tr '\\0' '\\n' 2>/dev/null < "/proc/$orcad_lp/environ"); ` +
    `if [ -n "$orcad_le" ]; then if printf '%s\\n' "$orcad_le" | ` +
    `grep -qx ${quotePosixShell(`${ORCAD_WSL_HOST_ENV}=1`)}; then echo ${WSL_HOST_LAUNCH}; ` +
    `printf '%s\\n' "$orcad_le" | grep ${quotePosixShell(`^${ORCAD_WSL_DISTRO_GUID_ENV}=`)} || true; ` +
    `else echo ${OTHER_LAUNCH}; fi; fi;; esac`
  )
}

const DISTRO_GUID_LINE = new RegExp(`^${ORCAD_WSL_DISTRO_GUID_ENV}=(\\S+)`, 'm')

function parseLaunchFacts(output: string): WslOrcadLaunchFacts {
  // A pid file without its newline runs the pid and the answer together.
  const mode = output.includes(WSL_HOST_LAUNCH)
    ? 'wsl-host'
    : output.includes(OTHER_LAUNCH)
      ? 'other'
      : 'unknown'
  return { mode, distroGuid: DISTRO_GUID_LINE.exec(output)?.[1]?.toLowerCase() ?? null }
}

function parsePid(output: string): number | null {
  const pid = Number.parseInt(output, 10)
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null
}

export async function readWslOrcadPid(
  context: WslContext,
  fullVersion: string,
  signal?: AbortSignal
): Promise<number | null> {
  return parsePid(
    await execCommand(context.connection, pidCommand(context, fullVersion), {
      signal,
      readOnly: true
    })
  )
}

export function wslOrcadActiveProbeCommand(context: WslContext, fullVersion: string): string {
  return orcadActiveProbeCommand(
    context.host,
    managedOrcadInstallDir(context, fullVersion),
    // One section: parsePid reads only its first number.
    `${pidCommand(context, fullVersion)}\n${launchModeCommand(context, fullVersion)}`
  )
}

export async function probeWslActiveOrcad(
  context: WslContext,
  buildHash: string,
  fullVersion: string,
  signal?: AbortSignal
): Promise<{ readiness: ServeReadiness; pid: number | null; launch: WslOrcadLaunchFacts }> {
  const output = await readOrcadRemote(
    { conn: context.connection, host: context.host, signal },
    wslOrcadActiveProbeCommand(context, fullVersion)
  )
  const [liveness = '', readiness = '', pid = ''] = orcadActiveProbeSections(output, 3, fullVersion)
  const expectation = { buildHash, fullVersion }
  assertActiveOrcadLive(liveness, expectation)
  return {
    readiness: activeOrcadReadinessFromOutput(context.host, readiness, expectation),
    pid: parsePid(pid),
    launch: parseLaunchFacts(pid)
  }
}
