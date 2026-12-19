import type { RuntimeEnvironmentRegistration } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { useEffect, useState } from 'react'
import type { BundledSkillPlan } from '../../../../../shared/skills/bundled/bundled-skill-plan'
import { BUNDLED_ORCA_SKILL_UPDATE_REQUIRED_MESSAGE } from '../../../../../shared/skills/capabilities/skill-install-capability'
import {
  bundledSkillTargetKey,
  type BundledSkillTarget
} from '@/lib/skills/runtime/bundled-skill-target'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { planBundledSkillsOnTarget } from '@/runtime/skills/bundled/runtime-bundled-skills-client'

type ReviewedPlan = { plan: BundledSkillPlan | null; loading: boolean; error: string | null }

type ForcedPlanResult = {
  request: string
  registration: RuntimeEnvironmentRegistration | undefined
  plan: BundledSkillPlan | null
  error: string | null
}

/** Replan Replace choices through main with force paths; the renderer never edits operations and otherwise reuses the shared plan. */
export function useReviewedSkillPlan(
  target: BundledSkillTarget | null,
  sharedPlan: BundledSkillPlan | null,
  force: readonly string[],
  registration?: RuntimeEnvironmentRegistration
): ReviewedPlan {
  // Why the shared digest: a re-check of the shared plan must re-plan the forced one too.
  const request =
    force.length > 0 && sharedPlan && target
      ? [bundledSkillTargetKey(target), sharedPlan.planDigest, ...force].join('\n')
      : ''
  const [result, setResult] = useState<ForcedPlanResult | null>(null)

  useEffect(() => {
    if (!request || !target) {
      return
    }
    let cancelled = false
    const forced = request.split('\n').slice(2)
    planBundledSkillsOnTarget(target, { force: forced }).then(
      (result) => {
        if (!cancelled) {
          setResult(
            result.kind === 'plan'
              ? { request, registration, plan: result.plan, error: null }
              : {
                  request,
                  registration,
                  plan: null,
                  error: BUNDLED_ORCA_SKILL_UPDATE_REQUIRED_MESSAGE
                }
          )
        }
      },
      (error: unknown) => {
        if (!cancelled) {
          setResult({
            request,
            registration,
            plan: null,
            error: readIpcErrorDetail(error) ?? String(error)
          })
        }
      }
    )
    return () => {
      cancelled = true
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `request` names the target.
  }, [request, registration])

  if (!request) {
    return { plan: sharedPlan, loading: false, error: null }
  }
  // Why: a result for an older toggle set is never shown as this one's.
  if (result?.request !== request || result.registration !== registration) {
    return { plan: null, loading: true, error: null }
  }
  return { plan: result.plan, loading: false, error: result.error }
}
