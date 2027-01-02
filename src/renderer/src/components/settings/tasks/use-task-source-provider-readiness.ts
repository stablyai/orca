import { useMemo } from 'react'
import {
  GLOBAL_AGENT_SKILL_SOURCE_KINDS,
  useInstalledAgentSkillNames
} from '@/hooks/skills/discovery/useInstalledAgentSkills'
import { useActiveProjectSkillRuntime } from '@/hooks/skills/runtime/useActiveProjectSkillRuntime'
import { useLinearProviderConnected } from '@/lib/work-items/linear/useLinearProviderConnected'
import { LINEAR_AGENT_SKILL_NAMES } from '@/lib/skills/installation/agent-feature-skill-names'
import {
  getProviderRuntimeContextKey,
  useProviderRuntimeSessionGeneration
} from '@/runtime/hosts/observations/provider-runtime-context'
import { recomputeOn } from '@/lib/recompute-on'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { hasUsableJiraAccess } from '#shared/jira/jira-site-access'
import { hasUsableLinearAccess } from '#shared/linear/linear-usable-access'
import type { PreflightCardStatuses } from '../../integrations/source-control/source-control-preflight-card-status'
import { usePickedIntegrationConnections } from '../../integrations/task-trackers/task-tracker-host-adapters'
import type { TaskProvider } from '../../../../../shared/work-items/task-providers'
import type { TaskProviderReadiness } from './task-source-setup-state'

export function useTaskSourceProviderReadiness(
  visibleProviders: readonly TaskProvider[],
  review: PreflightCardStatuses
): Record<TaskProvider, TaskProviderReadiness> {
  const settings = useAppStoreKey('settings')
  const jiraStatus = useAppStoreKey('jiraStatus')
  const jiraStatusChecked = useAppStoreKey('jiraStatusChecked')
  const jiraStatusContextKey = useAppStoreKey('jiraStatusContextKey')
  const picked = usePickedIntegrationConnections()
  const defaultLinearConnected = useLinearProviderConnected()
  const linearStatusChecked = useAppStoreKey('linearStatusChecked')
  const linearStatusContextKey = useAppStoreKey('linearStatusContextKey')
  const providerRuntimeSessionGeneration = useProviderRuntimeSessionGeneration()
  const providerRuntimeContextKey = recomputeOn([providerRuntimeSessionGeneration], () =>
    getProviderRuntimeContextKey(settings)
  )
  const activeSkillRuntime = useActiveProjectSkillRuntime()

  const {
    installed: linearSkillInstalled,
    loading: linearSkillLoading,
    settled: linearSkillSettled,
    installedUnverifiable: linearSkillUnverifiable
  } = useInstalledAgentSkillNames(LINEAR_AGENT_SKILL_NAMES, {
    discoveryTarget: activeSkillRuntime.discoveryTarget,
    sourceKinds: GLOBAL_AGENT_SKILL_SOURCE_KINDS
  })

  const reviewUnavailable = review.unavailable
  const reviewChecking = !reviewUnavailable && review.statuses.ghStatus === 'checking'
  const githubConnected = !reviewUnavailable && review.statuses.ghStatus === 'connected'
  const gitlabConnected = !reviewUnavailable && review.statuses.glabStatus === 'connected'
  const jiraChecking = picked.jira
    ? picked.jira.checking
    : jiraStatusContextKey !== providerRuntimeContextKey || !jiraStatusChecked
  const jiraConnected = !jiraChecking && hasUsableJiraAccess(picked.jira?.status ?? jiraStatus)
  const jiraUnavailable = Boolean(picked.jira?.unreachableNote)
  const linearChecking = picked.linear
    ? picked.linear.checking
    : linearStatusContextKey !== providerRuntimeContextKey || !linearStatusChecked
  const linearConnected = picked.linear
    ? hasUsableLinearAccess(picked.linear.status)
    : defaultLinearConnected
  const linearUnavailable = Boolean(picked.linear?.unreachableNote)
  // Normalization returns a new array, so memoize by provider contents.
  const visibleProvidersKey = visibleProviders.join(',')

  return useMemo(() => {
    const visible = new Set(visibleProvidersKey.split(',') as TaskProvider[])
    return {
      github: {
        connected: githubConnected,
        checking: reviewChecking,
        unavailable: reviewUnavailable,
        visible: visible.has('github')
      },
      gitlab: {
        connected: gitlabConnected,
        checking: reviewChecking,
        unavailable: reviewUnavailable,
        visible: visible.has('gitlab')
      },
      linear: {
        connected: linearConnected,
        checking: linearChecking,
        unavailable: linearUnavailable,
        skillInstalled: linearSkillInstalled,
        skillChecking: linearSkillLoading && !linearSkillSettled,
        skillUnverifiable: linearSkillUnverifiable,
        visible: visible.has('linear')
      },
      jira: {
        connected: jiraConnected,
        checking: jiraChecking,
        unavailable: jiraUnavailable,
        visible: visible.has('jira')
      }
    }
  }, [
    githubConnected,
    gitlabConnected,
    jiraChecking,
    jiraConnected,
    jiraUnavailable,
    linearChecking,
    linearConnected,
    linearUnavailable,
    linearSkillInstalled,
    linearSkillLoading,
    linearSkillSettled,
    linearSkillUnverifiable,
    reviewChecking,
    reviewUnavailable,
    visibleProvidersKey
  ])
}
