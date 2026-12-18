import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { BundledSkillPlan } from '../../../../../shared/skills/bundled/bundled-skill-plan'
import { bundledSkillSetupAttentionMessage } from '@/components/skills/setup/bundled-skill-setup-result-copy'
import {
  bundledSkillSetupChanges,
  type BundledSkillSetupChanges
} from '@/components/skills/setup/bundled-skill-setup-copy'
import { useEffect, useState } from 'react'
import {
  bundledSkillInstallAction,
  type BundledSkillInstallAction
} from '../../../../../shared/skills/bundled/bundled-skill-summary'
import {
  bundledSkillTargetKey,
  type BundledSkillTarget
} from '@/lib/skills/runtime/bundled-skill-target'
import { useBundledSkillRegistration } from '../runtime/use-bundled-skill-registration'
import {
  planBundledSkillsOnTarget,
  type BundledSkillUnsupportedReason
} from '@/runtime/skills/bundled/runtime-bundled-skills-client'
import {
  INSTALLED_AGENT_SKILLS_CHANGED_EVENT,
  INSTALLED_AGENT_SKILLS_REFRESHED_EVENT
} from '../discovery/installed-agent-skills-change-event'
import { useActiveProjectSkillRuntime } from '../runtime/useActiveProjectSkillRuntime'
import { getManagedTopodSshTargetId } from '../../../../../shared/execution-host/managed-topod-execution-host'
import {
  skillBackupHost,
  skillBackupLocation,
  type SkillBackupLocation
} from '@/components/skills/freshness/skill-backup-location'

/** `unknown`: the owning host's check failed. */
export type BundledSkillInstallActionState =
  | (BundledSkillInstallAction & {
      changes?: BundledSkillSetupChanges
      attentionMessage?: string
      plan?: BundledSkillPlan
      /** Where Replace would move the current copy, on the planned host. */
      backup?: SkillBackupLocation
    })
  | { kind: 'loading' }
  | { kind: 'unsupported'; reason: BundledSkillUnsupportedReason }
  | { kind: 'unknown' }

const LOADING: BundledSkillInstallActionState = { kind: 'loading' }
const UNKNOWN: BundledSkillInstallActionState = { kind: 'unknown' }

export function useBundledSkillInstallAction(
  skillNames: readonly string[],
  options: { enabled: boolean; refreshKey: string; target?: BundledSkillTarget | null }
): BundledSkillInstallActionState {
  const activeTarget = useActiveProjectSkillRuntime().bundledSkillTarget
  const target = options.target === undefined ? activeTarget : options.target
  const targetKey = target ? bundledSkillTargetKey(target) : null
  const registration = useBundledSkillRegistration(target)
  const unavailable = useAppStoreWithHostStatuses((state, statuses) => {
    if (target?.kind !== 'environment') {
      return null
    }
    const snapshot = statuses.get(target.environmentId)?.snapshot
    if (!snapshot?.retired && snapshot?.transport !== 'disconnected') {
      return null
    }
    const environment = state.runtimeEnvironments.find((entry) => entry.id === target.environmentId)
    return environment && getManagedTopodSshTargetId(environment) ? 'connect-host' : 'unknown'
  })
  const namesKey = skillNames.join(',')
  const planKey = options.enabled && targetKey && !unavailable ? `${targetKey}|${namesKey}` : null
  const [answer, setAnswer] = useState<{
    key: string
    registration: typeof registration
    action: BundledSkillInstallActionState
  }>()
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    const onChanged = (): void => setRevision((value) => value + 1)
    window.addEventListener(INSTALLED_AGENT_SKILLS_CHANGED_EVENT, onChanged)
    window.addEventListener(INSTALLED_AGENT_SKILLS_REFRESHED_EVENT, onChanged)
    return () => {
      window.removeEventListener(INSTALLED_AGENT_SKILLS_CHANGED_EVENT, onChanged)
      window.removeEventListener(INSTALLED_AGENT_SKILLS_REFRESHED_EVENT, onChanged)
    }
  }, [])

  useEffect(() => {
    if (!planKey || !target) {
      setAnswer(undefined)
      return
    }
    let ignore = false
    void (async () => {
      try {
        const request = { names: namesKey.split(',') }
        const planned = await planBundledSkillsOnTarget(target, request)
        const action: BundledSkillInstallActionState =
          planned.kind === 'plan'
            ? {
                ...bundledSkillInstallAction(planned.plan),
                plan: planned.plan,
                backup: skillBackupLocation(planned.plan.homeDirectory, skillBackupHost(target)),
                changes: bundledSkillSetupChanges(planned.plan),
                attentionMessage: bundledSkillSetupAttentionMessage(planned.plan)
              }
            : planned
        if (!ignore) {
          setAnswer({ key: planKey, registration, action })
        }
      } catch {
        if (!ignore) {
          setAnswer({ key: planKey, registration, action: UNKNOWN })
        }
      }
    })()
    return () => {
      ignore = true
    }
  }, [planKey, registration, namesKey, options.refreshKey, revision, target])

  if (unavailable) {
    return unavailable === 'connect-host'
      ? { kind: 'unsupported', reason: 'connect-host' }
      : UNKNOWN
  }
  return planKey && answer?.key === planKey && answer.registration === registration
    ? answer.action
    : LOADING
}
