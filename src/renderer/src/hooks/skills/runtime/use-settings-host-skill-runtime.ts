import { useMemo } from 'react'
import type { SettingsHostScope } from '@/components/settings/host-scope/settings-host-scope'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import type { ProjectSkillRuntime } from '@/lib/skills/runtime/project-skill-runtime-resolution'
import { useActiveProjectSkillRuntime } from './useActiveProjectSkillRuntime'

export type SettingsHostSkillRuntime = ProjectSkillRuntime & {
  /** False when the picked Settings host was removed from the saved catalog. */
  available: boolean
}

const UNAVAILABLE_SETTINGS_HOST_SKILL_RUNTIME: SettingsHostSkillRuntime = Object.freeze({
  discoveryRuntimeTarget: null,
  installDisabledReason: null,
  canUseSkillFreshness: false,
  bundledSkillTarget: null,
  available: false
})

/** Resolves skill discovery and install targets for the Settings Host picker, never falling back locally when a saved host is unavailable. */
export function useSettingsHostSkillRuntime(
  hostScope?: SettingsHostScope
): SettingsHostSkillRuntime {
  const unavailable = Boolean(hostScope && !hostScope.available)
  const hostId =
    hostScope && hostScope.available ? getRuntimeTargetHostId(hostScope.target) : undefined
  const resolved = useActiveProjectSkillRuntime(hostId)
  return useMemo(
    () =>
      unavailable ? UNAVAILABLE_SETTINGS_HOST_SKILL_RUNTIME : { ...resolved, available: true },
    [resolved, unavailable]
  )
}
