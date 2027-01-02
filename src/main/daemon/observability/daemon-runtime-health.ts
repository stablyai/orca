import type { ChildProcess } from 'node:child_process'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { DAEMON_JIT_RUNTIME_NAME } from '#shared/runtime/desktop-bun-aot-runtime'
import { ORCA_INTERNAL_CHILD_FLAG } from '#shared/runtime/orcad-internal-child'
import { classifyDaemonAppVersionMatch } from '#shared/telemetry/daemon-adoption-telemetry'
import { getKnownLocalDaemonPid } from '../../memory/local-daemon-pid'
import {
  bunAotDaemonKind,
  trackAdoptedDaemon,
  trackHelperExit,
  watchHelperMemory,
  type BunAotHelper,
  type BunAotHelperHealthProbe,
  type HelperExit
} from '../../bun-runtime/bun-aot-helper-session-health'
import { startBunAotHelperHealthProbe } from '../../bun-runtime/bun-aot-runtime-health'
import { readWindowsProcessTable } from '../../windows/windows-process-table'
import { readProcessCommandLine } from '../endpoint/identity/daemon-process-inspection'
import { isNodeXtermFastPathOn } from '../emulation/xterm-fast-path-switch'
import type { DaemonEndpointIdentity } from '../protocol/daemon-hello-protocol'
import { macDaemonEnd } from './mac-daemon-end'

const MAX_KNOWN_DAEMONS = 16
const helperByNonce = new Map<string, BunAotHelper>()

function noteDaemonRuntime(launchNonce: string, helper: BunAotHelper): void {
  helperByNonce.set(launchNonce, helper)
  if (helperByNonce.size > MAX_KNOWN_DAEMONS) {
    helperByNonce.delete(helperByNonce.keys().next().value ?? '')
  }
}

export const helperForDaemon = (launchNonce: string): BunAotHelper | undefined =>
  helperByNonce.get(launchNonce)

export const startDaemonHealthProbe = (
  { forkEntryPath }: { forkEntryPath: string },
  bunRole: 'daemon' | 'jit_daemon' | null
): BunAotHelperHealthProbe => {
  const kind = bunAotDaemonKind(forkEntryPath)
  const probe = startBunAotHelperHealthProbe(bunRole ?? 'daemon', bunRole !== null, kind)
  if (bunRole === null && kind === 'terminal') {
    probe.helper.xterm_fast_path = isNodeXtermFastPathOn()
  }
  return probe
}

/** launchd owns its daemon, so without a child the authenticated PID says whether it still runs. */
export function markDaemonReady(
  probe: BunAotHelperHealthProbe,
  { pid, launchNonce }: DaemonEndpointIdentity,
  child?: ChildProcess
): void {
  noteDaemonRuntime(launchNonce, probe.helper)
  probe.markReady(pid, () =>
    child ? child.exitCode === null && child.signalCode === null : getKnownLocalDaemonPid() === pid
  )
}

/** Without a known runtime the death stays in `daemon_lifecycle` only. */
export function trackDaemonDeath(
  daemon: { nonce: string | null; startedAtMs: number | null },
  exit: HelperExit | null
): void {
  const helper = daemon.nonce ? helperByNonce.get(daemon.nonce) : undefined
  if (!helper || !daemon.nonce || daemon.startedAtMs === null) {
    return
  }
  // launchd, not this app, sees its daemon end.
  if (process.platform === 'darwin' && exit === null) {
    const { job, code, signal } = macDaemonEnd(daemon.nonce)
    const seen = { code: code ?? null, signal: signal ?? null }
    trackHelperExit(helper, daemon.startedAtMs, seen, job)
    return
  }
  trackHelperExit(helper, daemon.startedAtMs, exit)
}

/** Daemons from before this launch cannot say what runs them; only Bun ones carry the internal-child flag. */
export async function reportAdoptedDaemonRuntimes(
  identities: readonly (DaemonEndpointIdentity | null)[]
): Promise<void> {
  try {
    for (const identity of identities) {
      if (!identity || helperByNonce.has(identity.launchNonce)) {
        continue
      }
      const { pid, launchNonce, startedAtMs, appVersion } = identity
      const commandLine =
        process.platform === 'win32'
          ? (await readWindowsProcessTable()).find((row) => row.pid === pid)?.command
          : await readProcessCommandLine(pid, process.platform)
      if (!commandLine) {
        continue
      }
      const isBun = commandLine.includes(ORCA_INTERNAL_CHILD_FLAG)
      // The macOS launchd helper is named after its bundle instead.
      const isJit =
        commandLine.includes(DAEMON_JIT_RUNTIME_NAME) ||
        (isBun && commandLine.includes('Orca Agents.app/'))
      const helper: BunAotHelper = {
        child_role: 'daemon',
        daemon_kind: 'terminal',
        ...(isBun
          ? { runtime_mode: 'bun_aot', daemon_build: isJit ? 'jit' : 'aot' }
          : { runtime_mode: 'electron_node', xterm_fast_path: isNodeXtermFastPathOn() })
      }
      noteDaemonRuntime(launchNonce, helper)
      trackAdoptedDaemon(
        helper,
        startedAtMs,
        classifyDaemonAppVersionMatch(appVersion, getAppEnvironment().getVersion())
      )
      const isAlive = (): boolean => getKnownLocalDaemonPid() === pid
      if (isAlive()) {
        watchHelperMemory({ helper, pid, startedAtMs, isAlive })
      }
    }
  } catch {
    // Telemetry must never affect the installed provider.
  }
}
