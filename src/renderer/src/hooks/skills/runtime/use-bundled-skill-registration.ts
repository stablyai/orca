import { useSyncExternalStore } from 'react'
import type { BundledSkillTarget } from '@/lib/skills/runtime/bundled-skill-target'
import { runtimeEnvironmentPairingId } from '@/runtime/hosts/teammate-views/teammate-view-environment'
import {
  getRuntimeEnvironmentRegistration,
  getRuntimeEnvironmentRevision,
  isRuntimeEnvironmentContinuationPending,
  resolveContinuedRuntimeEnvironmentRevision,
  runtimeEnvironmentLifetime,
  sharesRuntimeHostKey,
  type RuntimeEnvironmentRegistration,
  onRuntimeEnvironmentRevisionsPublished
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'

function skillPairingId(target: BundledSkillTarget | null): string | null {
  return target?.kind === 'environment' ? runtimeEnvironmentPairingId(target.environmentId) : null
}

export function bundledSkillRegistration(
  target: BundledSkillTarget | null
): RuntimeEnvironmentRegistration | undefined {
  const id = skillPairingId(target)
  return id === null ? undefined : getRuntimeEnvironmentRegistration(id)
}

// A key rotation can invalidate a plan while the same machine is still updating files.
export function captureSkillUpdateHost(target: BundledSkillTarget): (() => boolean) | undefined {
  const id = skillPairingId(target)
  if (id === null) {
    return
  }
  const revision = getRuntimeEnvironmentRevision(id)
  if (revision === undefined) {
    return
  }
  const registration = getRuntimeEnvironmentRegistration(id)
  const { signal } = runtimeEnvironmentLifetime(id)
  return () => {
    if (registration && sharesRuntimeHostKey(registration, getRuntimeEnvironmentRegistration(id))) {
      return true
    }
    const continued = resolveContinuedRuntimeEnvironmentRevision(id, revision)
    return (
      !signal.aborted &&
      (continued === getRuntimeEnvironmentRevision(id) ||
        isRuntimeEnvironmentContinuationPending(id, continued))
    )
  }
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
