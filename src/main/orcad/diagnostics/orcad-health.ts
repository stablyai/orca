// RPC readiness cannot prove terminal health; cross the daemon socket boundary for its own self-test.
import { isBunCompiledExecutable } from '../../../shared/runtime/bun-compiled-executable'
import { hashOrcadLauncher } from '../../../shared/remote-runtime/orcad-distribution/orcad-build-identity'
import { confirmPtyProcessCeiling } from '../../../shared/terminal/pty/native-process/pty-process-ceiling-state'
import process from 'node:process'
import { checkDaemonHealthWithCoverage, type DaemonHealth } from '../../daemon/health/daemon-health'
import { ptySpawnHealthPlatformCoverage } from '../../daemon/health/daemon-health-identity'
import {
  daemonOwnsFreshPersistentPtys,
  getDaemonEndpointFacts,
  readDaemonProviderLifecycle,
  readDaemonPidRecord
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import type { OrcadProfileStateAuthoritySelection } from '../profile-state/orcad-profile-state-telemetry'
import { ORCAD_STOP_REQUESTS_CAPABILITY } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-stop-request'
import type { OrcadIdleStopRecord } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-idle-exit'
import { orcadPreviousUnexpectedExit } from '../host-lifecycle/orcad-unexpected-exit'
import type {
  OrcadHealth,
  TerminalDaemonHealth
} from '../../../shared/remote-runtime/orcad-distribution/orcad-health-types'

export type { OrcadHealth, TerminalDaemonHealth }

/** Distinguish real PTY spawn coverage from handshake-only platform probes. */
type PtySelfTestCoverage = 'pty-spawn' | 'handshake'

type PtySelfTest = {
  ok: boolean
  coverage: PtySelfTestCoverage
  verdict: DaemonHealth | 'no-daemon'
  durationMs: number
}

const cachedBuildHashes = new Map<string, string>()

/** Hash launcher contents: inherited version strings cannot prove that rollback replaced a build. */
export function computeOrcadBuildHash(entryPath = process.argv[1]): string {
  const targetPath = isBunCompiledExecutable(entryPath) ? process.execPath : entryPath
  if (!targetPath) {
    return 'unknown'
  }
  // Only cache for the default running entry (immutable versioned slot); explicit test paths compute fresh.
  if (entryPath === process.argv[1]) {
    const cached = cachedBuildHashes.get(targetPath)
    if (cached) {
      return cached
    }
  }
  try {
    const hash = hashOrcadLauncher(targetPath)
    if (entryPath === process.argv[1]) {
      cachedBuildHashes.set(targetPath, hash)
    }
    return hash
  } catch {
    return 'unknown'
  }
}

/** Probe through the socket: responsive RPC alone cannot prove the daemon can create terminals. */
async function runTerminalDaemonSelfTest(
  facts: ReturnType<typeof getDaemonEndpointFacts>,
  now: () => number = () => Date.now()
): Promise<PtySelfTest> {
  const startedAt = now()
  if (!facts) {
    return {
      ok: false,
      coverage: ptySpawnHealthPlatformCoverage(),
      verdict: 'no-daemon',
      durationMs: now() - startedAt
    }
  }
  // Older daemons lack explicit coverage; fall back by platform.
  const { verdict, coverage } = await checkDaemonHealthWithCoverage(
    facts.socketPath,
    facts.tokenPath
  )
  return { ok: verdict === 'healthy', coverage, verdict, durationMs: now() - startedAt }
}

export async function collectTerminalDaemonHealth(): Promise<TerminalDaemonHealth> {
  const view = await readDaemonProviderLifecycle()
  const facts = view.kind === 'installed' ? getDaemonEndpointFacts() : null
  const selfTest = await runTerminalDaemonSelfTest(facts)
  if (!facts || view.kind === 'uncertainty' || !view.isCurrent()) {
    const absent = (view.kind === 'never-installed' || view.kind === 'exited') && view.isCurrent()
    return {
      state: absent ? 'absent' : 'degraded',
      ownsFreshSessions: false,
      pid: null,
      buildVersion: null,
      entryPath: null,
      protocolVersion: null,
      cgroupUnit: null,
      selfTest: absent ? selfTest : { ...selfTest, ok: false, verdict: 'unreachable' }
    }
  }
  const record = readDaemonPidRecord()
  const ownsFreshSessions = daemonOwnsFreshPersistentPtys()
  return {
    // Failed spawn probes can coexist with live sessions; degradation must not imply their exit.
    state:
      selfTest.ok && ownsFreshSessions
        ? 'live'
        : selfTest.verdict === 'no-daemon'
          ? 'absent'
          : 'degraded',
    ownsFreshSessions,
    pid: record?.pid ?? null,
    buildVersion: record?.appVersion ?? null,
    entryPath: record?.entryPath ?? null,
    protocolVersion: facts.protocolVersion,
    cgroupUnit: record?.cgroupUnit ?? null,
    processCeiling: confirmPtyProcessCeiling(record?.processCeiling ?? null),
    selfTest
  }
}

export async function collectOrcadHealth(
  buildVersion: string,
  profileStateAuthority?: OrcadProfileStateAuthoritySelection,
  previousIdleStop?: OrcadIdleStopRecord | null
): Promise<OrcadHealth> {
  return {
    buildHash: computeOrcadBuildHash(),
    buildVersion,
    nodeVersion: process.versions.node,
    nodeAbi: process.versions.modules ?? 'unknown',
    platform: process.platform,
    arch: process.arch,
    pid: process.pid,
    terminalDaemon: await collectTerminalDaemonHealth(),
    ...(profileStateAuthority ? { profileStateAuthority } : {}),
    stopRequests: ORCAD_STOP_REQUESTS_CAPABILITY,
    fencedManagedStop: true,
    ...(previousIdleStop !== undefined ? { previousIdleStop } : {}),
    previousUnexpectedExit: orcadPreviousUnexpectedExit()
  }
}
