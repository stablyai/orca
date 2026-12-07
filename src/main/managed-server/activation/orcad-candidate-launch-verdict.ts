import { evaluateOrcadActivation, type OrcadActivationVerdict } from './orcad-activation-gate'
import { orcadActivationTransactionRoot } from './orcad-activation-transaction'
import type { OrcadReadinessParse } from '../install/orcad-remote-launch'
import { createOrcadLaunchId } from '../install/orcad-remote-host-support'
import {
  launchOrcadAndAwaitReadiness,
  type OrcadRemoteExecTarget
} from '../install/orcad-remote-runtime-control'
import { isUnconfirmedSshCommandTermination } from '../../ssh/remote-exec/remote-exec-command'

type CandidateLaunchTarget = Parameters<typeof launchOrcadAndAwaitReadiness>[0] &
  OrcadRemoteExecTarget & {
    remoteHome: string
    nodePath: string
    userDataDir: string
    bindHost: string
    port: number
  }

/** Rethrow unconfirmed SSH cleanup: it provides no candidate evidence and must never mean rejection. */
export async function launchAndJudgeOrcadSlot(
  options: CandidateLaunchTarget,
  slot: { remoteInstallDir: string; fullVersion: string; buildHash: string }
): Promise<{ verdict: OrcadActivationVerdict; launchError: unknown; launchId: string }> {
  const launchId = options.launchId ?? createOrcadLaunchId()
  let parsed: OrcadReadinessParse | null = null
  let launchError: unknown
  try {
    parsed = await launchOrcadAndAwaitReadiness(
      { ...options, launchId },
      {
        remoteInstallDir: slot.remoteInstallDir,
        nodePath: options.nodePath,
        fullVersion: slot.fullVersion,
        userDataDir: options.userDataDir,
        bindHost: options.bindHost,
        port: options.port,
        activationRoot: orcadActivationTransactionRoot(options.host, options.remoteHome)
      }
    )
  } catch (error) {
    if (isUnconfirmedSshCommandTermination(error)) {
      throw error
    }
    launchError = error
  }
  const verdict = evaluateOrcadActivation(parsed?.state === 'ready' ? parsed.readiness : null, {
    buildHash: slot.buildHash,
    fullVersion: slot.fullVersion
  })
  return { verdict, launchError, launchId }
}
