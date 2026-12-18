import { useSyncExternalStore } from 'react'
import type { BundledSkillTarget } from '@/lib/skills/runtime/bundled-skill-target'
import { runtimeEnvironmentPairingId } from '@/runtime/hosts/teammate-views/teammate-view-environment'
import {
  getRuntimeEnvironmentRegistration,
  type RuntimeEnvironmentRegistration,
  onRuntimeEnvironmentRevisionsPublished
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'

export function bundledSkillRegistration(
  target: BundledSkillTarget | null
): RuntimeEnvironmentRegistration | undefined {
  const id =
    target?.kind === 'environment' ? runtimeEnvironmentPairingId(target.environmentId) : null
  return id === null ? undefined : getRuntimeEnvironmentRegistration(id)
}

function subscribeDisabled(): () => void {
  return () => {}
}

/** A saved server ID can name a new machine while a plan or install is pending. */
export function useBundledSkillRegistration(
  target: BundledSkillTarget | null
): RuntimeEnvironmentRegistration | undefined {
  return useSyncExternalStore(
    target?.kind === 'environment' ? onRuntimeEnvironmentRevisionsPublished : subscribeDisabled,
    () => bundledSkillRegistration(target),
    () => undefined
  )
}
