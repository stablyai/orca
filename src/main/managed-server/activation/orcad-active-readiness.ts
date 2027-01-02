import { endOrcadLaunchBlockStreaksOn } from './orcad-launch-blocked'
import { evaluateOrcadActivation, type OrcadActivationExpectation } from './orcad-activation-gate'
import {
  orcadLivenessProbeCommand,
  parseOrcadLiveness,
  type OrcadLaunchSpec,
  type OrcadReadinessParse
} from '../install/launch/orcad-remote-launch'
import {
  execOrcadRemote,
  readOrcadRemote,
  launchOrcadAndAwaitReadiness,
  type OrcadRemoteExecTarget
} from '../install/orcad-remote-runtime-control'
import {
  parseOrcadReadinessWaitOutput,
  readOrcadReadinessNowCommand
} from '../install/launch/orcad-remote-readiness-wait'
import type { ServeReadiness } from '../../server/serve-readiness'
import { withOrcadLogTail } from '../install/orcad-remote-log-tail'
import {
  isWindowsRemoteHost,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'

export const ORCAD_ACTIVE_PROBE_SECTION_END = '__ORCA_ACTIVE_PROBE_END__'

type OrcadReadinessFailureVerdict = 'exited' | 'unverifiable' | 'rejected'

export class OrcadActiveReadinessError extends Error {
  constructor(
    readonly verdict: OrcadReadinessFailureVerdict,
    message: string
  ) {
    super(message)
    this.name = 'OrcadActiveReadinessError'
  }
}

/** A launched orcad that did not publish acceptable readiness; inspection failures stay the base error. */
export class OrcadLaunchReadinessError extends OrcadActiveReadinessError {
  constructor(
    verdict: OrcadReadinessFailureVerdict,
    message: string,
    /** A setup deferral code, when the host proved why the launch failed. */
    readonly code?: string
  ) {
    super(verdict, message)
    this.name = 'OrcadLaunchReadinessError'
  }
}

function gatedReadiness(
  parsed: OrcadReadinessParse,
  expectation: OrcadActivationExpectation,
  label: string
): ServeReadiness {
  const readiness = parsed.state === 'ready' ? parsed.readiness : null
  const verdict = evaluateOrcadActivation(readiness, expectation)
  if (verdict.decision === 'reject') {
    throw new OrcadActiveReadinessError(
      'rejected',
      `${label} failed its readiness check: ${verdict.reason}`
    )
  }
  if (!readiness) {
    throw new OrcadActiveReadinessError(
      'rejected',
      `${label} passed activation without a readiness payload.`
    )
  }
  const coverage = orcadDaemonCoverageRefusal(readiness)
  if (coverage) {
    throw new OrcadActiveReadinessError('rejected', `${label} ${coverage}`)
  }
  return readiness
}

/** Require PTY self-test coverage, or handshake on platforms that cannot spawn-probe. Older slots without coverage metadata retain the identity-only gate. */
function orcadDaemonCoverageRefusal(readiness: ServeReadiness): string | null {
  const health = readiness.health
  const coverage = health?.terminalDaemon?.selfTest?.coverage
  if (!health || coverage === undefined || coverage === 'pty-spawn') {
    return null
  }
  if (coverage === 'handshake' && health.platform === 'win32') {
    return null
  }
  return (
    `reported terminal-daemon coverage '${String(coverage)}', which does not prove a PTY can ` +
    `be created on ${health.platform}.`
  )
}

/** POSIX: liveness then readiness in one exec; each earlier section ends with a marker on its own line. */
export function orcadActiveProbeCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string,
  ...further: string[]
): string {
  return [
    orcadLivenessProbeCommand(host, remoteInstallDir),
    readOrcadReadinessNowCommand(host, remoteInstallDir),
    ...further
  ].join(`\nprintf '\\n%s\\n' ${ORCAD_ACTIVE_PROBE_SECTION_END}\n`)
}

/** An answer cut short (or of any other shape) proves nothing about the process. */
export function orcadActiveProbeSections(
  output: string,
  count: number,
  fullVersion: string
): string[] {
  const sections = output.split(`\n${ORCAD_ACTIVE_PROBE_SECTION_END}\n`)
  if (sections.length !== count) {
    throw new OrcadActiveReadinessError(
      'unverifiable',
      `orcad ${fullVersion} process state is unverifiable.`
    )
  }
  return sections
}

export async function probeActiveOrcadReadiness(
  target: OrcadRemoteExecTarget & { remoteInstallDir: string },
  expectation: OrcadActivationExpectation
): Promise<ServeReadiness> {
  const { host, remoteInstallDir } = target
  let readinessOutput: string
  if (isWindowsRemoteHost(host)) {
    // Each Windows probe is its own powershell.exe command line.
    assertActiveOrcadLive(
      await execOrcadRemote(target, orcadLivenessProbeCommand(host, remoteInstallDir)),
      expectation
    )
    readinessOutput = await execOrcadRemote(
      target,
      readOrcadReadinessNowCommand(host, remoteInstallDir)
    )
  } else {
    const [liveness = '', readiness = ''] = orcadActiveProbeSections(
      await readOrcadRemote(target, orcadActiveProbeCommand(host, remoteInstallDir)),
      2,
      expectation.fullVersion
    )
    assertActiveOrcadLive(liveness, expectation)
    readinessOutput = readiness
  }
  const readiness = activeOrcadReadinessFromOutput(host, readinessOutput, expectation)
  // The active slot is live and ready: an earlier run of launch refusals on this host is over.
  endOrcadLaunchBlockStreaksOn(target.conn)
  return readiness
}

/** Throws unless the liveness probe's answer proves the active slot's process is running. */
export function assertActiveOrcadLive(
  livenessOutput: string,
  expectation: OrcadActivationExpectation
): void {
  const liveness = parseOrcadLiveness(livenessOutput)
  if (liveness === 'DEAD') {
    throw new OrcadActiveReadinessError(
      'exited',
      `orcad ${expectation.fullVersion} is recorded active but its process has exited.`
    )
  }
  if (liveness === 'NEVER_LAUNCHED') {
    throw new OrcadActiveReadinessError(
      'exited',
      `orcad ${expectation.fullVersion} is recorded active but was never started from its install directory.`
    )
  }
  if (liveness !== 'LIVE') {
    throw new OrcadActiveReadinessError(
      'unverifiable',
      `orcad ${expectation.fullVersion} process state is unverifiable.`
    )
  }
}

export function activeOrcadReadinessFromOutput(
  host: RemoteHostPlatform,
  readinessOutput: string,
  expectation: OrcadActivationExpectation
): ServeReadiness {
  return gatedReadiness(
    parseOrcadReadinessWaitOutput(host, readinessOutput),
    expectation,
    'The active orcad'
  )
}

/** Accept recovery/rollback launches only when they prove the expected build. */
export async function launchOrcadSlotAndAwaitReadiness(
  target: OrcadRemoteExecTarget & {
    readinessTimeoutMs?: number
    sleep?: (ms: number) => Promise<void>
  },
  spec: OrcadLaunchSpec,
  expectation: OrcadActivationExpectation
): Promise<ServeReadiness> {
  const parsed = await launchOrcadAndAwaitReadiness(target, spec)
  try {
    return gatedReadiness(parsed, expectation, `orcad ${spec.fullVersion}`)
  } catch (error) {
    if (!(error instanceof OrcadActiveReadinessError)) {
      throw error
    }
    const message = await withOrcadLogTail(target, spec.remoteInstallDir, error.message)
    throw new OrcadLaunchReadinessError(error.verdict, message)
  }
}
