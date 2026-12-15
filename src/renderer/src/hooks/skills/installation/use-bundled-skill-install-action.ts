import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { shallow } from '@/store/shallow'
import type { BundledSkillPlan } from '../../../../../shared/skills/bundled/bundled-skill-plan'
import { bundledSkillSetupAttentionMessage } from '@/components/skills/setup/bundled-skill-setup-result-copy'
import {
  bundledSkillSetupChanges,
  type BundledSkillSetupChanges
} from '@/components/skills/setup/bundled-skill-setup-copy'
import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  getRuntimeEnvironmentRevision,
  onRuntimeEnvironmentRevisionsPublished
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import {
  bundledSkillInstallAction,
  type BundledSkillInstallAction
} from '../../../../../shared/skills/bundled/bundled-skill-summary'
import {
  bundledSkillTargetKey,
  type BundledSkillTarget
} from '@/lib/skills/runtime/bundled-skill-target'
import {
  planBundledSkillsOnTarget,
  type BundledSkillUnsupportedReason
} from '@/runtime/skills/bundled/runtime-bundled-skills-client'
import {
  INSTALLED_AGENT_SKILLS_CHANGED_EVENT,
  INSTALLED_AGENT_SKILLS_REFRESHED_EVENT
} from '../discovery/installed-agent-skills-change-event'
import { useActiveProjectSkillRuntime } from '../runtime/useActiveProjectSkillRuntime'
import { getManagedOrcadSshTargetId } from '../../../../../shared/execution-host/managed-orcad-execution-host'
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
  // Latch target by key so structurally equal target literals never abort and re-fire planning.
  const [latchedTarget, setLatchedTarget] = useState<{
    key: string | null
    target: BundledSkillTarget | null
  }>({ key: targetKey, target })
  if (latchedTarget.key !== targetKey) {
    setLatchedTarget({ key: targetKey, target })
  }
  const stableTarget = latchedTarget.key === targetKey ? latchedTarget.target : target
  const environmentId = target?.kind === 'environment' ? target.environmentId : null
  const pairingRevision = useSyncExternalStore(
    onRuntimeEnvironmentRevisionsPublished,
    () => (environmentId ? getRuntimeEnvironmentRevision(environmentId) : undefined),
    () => (environmentId ? getRuntimeEnvironmentRevision(environmentId) : undefined)
  )
  const { unavailable, connectionEpoch } = useAppStoreWithHostStatuses((state, statuses) => {
    if (target?.kind !== 'environment') {
      return { unavailable: null, connectionEpoch: '' }
    }
    const entry = statuses.get(target.environmentId)
    const snapshot = entry?.snapshot
    const epoch = `${entry?.connectionGeneration ?? 0}:${entry?.hostContactEpoch ?? 0}`
    if (
      !snapshot?.retired &&
      snapshot?.transport !== 'disconnected' &&
      snapshot?.verification !== 'blocked'
    ) {
      return { unavailable: null, connectionEpoch: epoch }
    }
    const environment = state.runtimeEnvironments.find((item) => item.id === target.environmentId)
    return {
      unavailable:
        environment && getManagedOrcadSshTargetId(environment) ? 'connect-host' : 'unknown',
      connectionEpoch: epoch
    }
  }, shallow)
  const namesKey = skillNames.join(',')
  const planKey =
    options.enabled && targetKey && !unavailable
      ? `${targetKey}@${pairingRevision ?? ''}/${connectionEpoch}|${namesKey}`
      : null
  const [answer, setAnswer] = useState<{ key: string; action: BundledSkillInstallActionState }>()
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
    if (!planKey || !stableTarget) {
      setAnswer(undefined)
      return
    }
    let ignore = false
    void (async () => {
      try {
        const request = { names: namesKey.split(',') }
        const planned = await planBundledSkillsOnTarget(stableTarget, request)
        const action: BundledSkillInstallActionState =
          planned.kind === 'plan'
            ? {
                ...bundledSkillInstallAction(planned.plan),
                plan: planned.plan,
                backup: skillBackupLocation(
                  planned.plan.homeDirectory,
                  skillBackupHost(stableTarget)
                ),
                changes: bundledSkillSetupChanges(planned.plan),
                attentionMessage: bundledSkillSetupAttentionMessage(planned.plan)
              }
            : planned
        if (!ignore) {
          setAnswer({ key: planKey, action })
        }
      } catch {
        if (!ignore) {
          setAnswer({ key: planKey, action: UNKNOWN })
        }
      }
    })()
    return () => {
      ignore = true
    }
  }, [planKey, namesKey, options.refreshKey, revision, stableTarget])

  if (unavailable) {
    return unavailable === 'connect-host'
      ? { kind: 'unsupported', reason: 'connect-host' }
      : UNKNOWN
  }
  return planKey && answer?.key === planKey ? answer.action : LOADING
}
