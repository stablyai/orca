import type {
  BundledSkillInstallResult,
  BundledSkillPlan,
  BundledSkillPlanRequest,
  LocalBundledSkillPlanRequest
} from '../../../../../shared/skills/bundled/bundled-skill-plan'
import {
  BUNDLED_ORCA_SKILL_AUTO_UPDATE_CAPABILITY,
  BUNDLED_ORCA_SKILL_CAPABILITY,
  BUNDLED_ORCA_SKILL_RENAMES_CAPABILITY
} from '../../../../../shared/skills/capabilities/skill-install-capability'
import { bundledSkillNames } from '../../../../../shared/skills/bundled/bundled-skill-names'
import type { BundledSkillTarget } from '@/lib/skills/runtime/bundled-skill-target'
import { runtimeEnvironmentPairingChangedError } from '../../rpc/environment-revisions/runtime-environment-pairing-refresh'
import {
  captureRuntimeTargetPairing,
  type RuntimeTargetPairing
} from '../../rpc/environment-revisions/runtime-target-pairing'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import {
  runtimeEnvironmentCapabilityProof,
  runtimeEnvironmentSupportsCapability
} from '../../rpc/compatibility/runtime-capability-proof'

const BUNDLED_SKILL_PLAN_TIMEOUT_MS = 60_000
const BUNDLED_SKILL_EXECUTE_TIMEOUT_MS = 5 * 60_000

async function supportsSelectedNames(
  environmentId: string,
  names?: readonly string[]
): Promise<boolean> {
  return (
    !names?.some((name) => bundledSkillNames(name).length > 1) ||
    runtimeEnvironmentSupportsCapability(environmentId, BUNDLED_ORCA_SKILL_RENAMES_CAPABILITY)
  )
}

/** `unsupported`: the host answered its status and predates the capability ("Update Orca on
 *  the server"). A failed probe is not this; it rejects like any other error. */
export type BundledSkillPlanResult =
  | { kind: 'plan'; plan: BundledSkillPlan }
  /** `connect-host`: an SSH host no Orca server serves yet; never planned on this machine. */
  | { kind: 'unsupported'; reason: BundledSkillUnsupportedReason }

export type BundledSkillUnsupportedReason = 'update-server' | 'connect-host'

function localPlanRequest(
  target: Extract<BundledSkillTarget, { kind: 'local' }>,
  request: BundledSkillPlanRequest
): LocalBundledSkillPlanRequest {
  return {
    ...request,
    ...(target.agent ? { agent: target.agent } : {}),
    ...(target.includeAgent ? { includeAgent: target.includeAgent } : {})
  }
}

// The host each remote plan came from: a re-paired server ID can name a machine nobody reviewed,
// and identical skills there give the same digest.
const planPairings = new WeakMap<
  BundledSkillPlan,
  RuntimeTargetPairing<Extract<BundledSkillTarget, { kind: 'environment' }>>
>()

/** Plans on the host that runs the agents; a paired host plans its own disk, never this one's. */
export async function planBundledSkillsOnTarget(
  target: BundledSkillTarget,
  request: BundledSkillPlanRequest
): Promise<BundledSkillPlanResult> {
  if (target.kind === 'ssh') {
    return { kind: 'unsupported', reason: 'connect-host' }
  }
  if (target.kind !== 'environment') {
    const plan = await window.api.skills.bundledPlan(localPlanRequest(target, request))
    return { kind: 'plan', plan }
  }
  const pairing = captureRuntimeTargetPairing(target)
  if (
    !(await runtimeEnvironmentSupportsCapability(
      target.environmentId,
      BUNDLED_ORCA_SKILL_CAPABILITY
    )) ||
    !(await supportsSelectedNames(target.environmentId, request.names))
  ) {
    return { kind: 'unsupported', reason: 'update-server' }
  }
  const plan = await callRuntimeRpc(pairing.target, 'skills.planBundledOrca', request, {
    timeoutMs: BUNDLED_SKILL_PLAN_TIMEOUT_MS
  })
  planPairings.set(plan, pairing)
  return { kind: 'plan', plan }
}

/** Runs the `plan` that `request` produced, and only on the host that planned it. */
export async function executeBundledSkillsOnTarget(
  target: BundledSkillTarget,
  plan: BundledSkillPlan,
  request: BundledSkillPlanRequest,
  beforeSend?: () => void
): Promise<BundledSkillInstallResult> {
  const { planDigest } = plan
  if (target.kind === 'ssh') {
    throw new Error('skill-install-ssh-host-not-served')
  }
  if (target.kind !== 'environment') {
    beforeSend?.()
    return window.api.skills.bundledExecute({
      planDigest,
      request: localPlanRequest(target, request)
    })
  }
  const pairing = planPairings.get(plan)
  if (!pairing) {
    throw runtimeEnvironmentPairingChangedError()
  }
  pairing.assertCurrent()
  if (!(await supportsSelectedNames(target.environmentId, request.names))) {
    throw new Error('Update Orca on the server to install renamed Orca skills.')
  }
  return callRuntimeRpc(
    pairing.target,
    'skills.executeBundledOrca',
    { planDigest, request },
    { timeoutMs: BUNDLED_SKILL_EXECUTE_TIMEOUT_MS, beforeSend }
  )
}

/**
 * Silently updates hash-verified copies of `names`; null when the host predates it, so the caller asks instead.
 * `recordOnly` only records copies already at the host's bytes and never updates a skill.
 */
export async function autoUpdateBundledSkillsOnTarget(
  target: BundledSkillTarget,
  names: string[],
  options: { recordOnly?: boolean } = {}
): Promise<BundledSkillInstallResult | null> {
  if (target.kind === 'ssh') {
    return null
  }
  const request = { names, ...(options.recordOnly ? { recordOnly: true as const } : {}) }
  if (target.kind !== 'environment') {
    return window.api.skills.bundledAutoUpdate(request)
  }
  // Why pinned: a re-pair while these probes await must not send this write to a different host.
  const proof = await runtimeEnvironmentCapabilityProof(
    target.environmentId,
    BUNDLED_ORCA_SKILL_AUTO_UPDATE_CAPABILITY
  )
  if (!proof.supported || !(await supportsSelectedNames(target.environmentId, names))) {
    return null
  }
  return callRuntimeRpc(
    { kind: 'environment', environmentId: target.environmentId },
    'skills.autoUpdateBundledOrca',
    request,
    {
      timeoutMs: BUNDLED_SKILL_EXECUTE_TIMEOUT_MS,
      expectedEnvironmentRuntimeId: proof.runtimeId,
      expectedEnvironmentPairingRevision: proof.pairingRevision
    }
  )
}
