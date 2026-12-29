import { useEffect, useMemo } from 'react'
import {
  GLOBAL_AGENT_SKILL_SOURCE_KINDS,
  useInstalledAgentSkillNames
} from '@/hooks/skills/discovery/useInstalledAgentSkills'
import { useActiveProjectSkillRuntime } from '@/hooks/skills/runtime/useActiveProjectSkillRuntime'
import { useLinearProviderConnected } from '@/lib/work-items/linear/useLinearProviderConnected'
import { LINEAR_AGENT_SKILL_NAMES } from '@/lib/skills/installation/agent-feature-skill-names'
import { getLocalPreflightContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { localPreflightContextKey } from '@/runtime/hosts/preflight/local-preflight-context-key'
import {
  getProviderRuntimeContextKey,
  useProviderRuntimeSessionGeneration
} from '@/runtime/hosts/observations/provider-runtime-context'
import { recomputeOn } from '@/lib/recompute-on'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { TaskProvider } from '../../../../../shared/work-items/task-providers'
import type { TaskProviderReadiness } from './task-source-setup-state'

export function useTaskSourceProviderReadiness(
  visibleProviders: readonly TaskProvider[]
): Record<TaskProvider, TaskProviderReadiness> {
  const settings = useAppStoreKey('settings')
  const preflightStatus = useAppStoreKey('preflightStatus')
  const preflightStatusChecked = useAppStoreKey('preflightStatusChecked')
  const preflightStatusContextKey = useAppStoreKey('preflightStatusContextKey')
  const preflightStatusError = useAppStoreKey('preflightStatusError')
  const preflightStatusLoading = useAppStoreKey('preflightStatusLoading')
  const expectedPreflightContextKey = useAppStore((s) =>
    localPreflightContextKey(getLocalPreflightContext(s))
  )
  const jiraStatus = useAppStoreKey('jiraStatus')
  const jiraStatusChecked = useAppStoreKey('jiraStatusChecked')
  const jiraStatusContextKey = useAppStoreKey('jiraStatusContextKey')
  const itsaplanStatus = useAppStoreKey('itsaplanStatus')
  const refreshItsaplanStatus = appStoreActions.refreshItsaplanStatus
  const linearConnected = useLinearProviderConnected()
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

  const preflightCurrent = preflightStatusContextKey === expectedPreflightContextKey
  const reviewChecking = preflightStatusLoading || !preflightStatusChecked || !preflightCurrent
  // Failed preflight retains stale status; reject it so Task Sources agrees with Integrations.
  const reviewReadyForConnection = !reviewChecking && preflightStatusError === null
  const reviewUnavailable = !reviewChecking && preflightStatusError !== null
  const githubConnected =
    reviewReadyForConnection &&
    preflightStatus?.gh?.installed === true &&
    preflightStatus.gh.authenticated === true
  const gitlabConnected =
    reviewReadyForConnection &&
    preflightStatus?.glab?.installed === true &&
    preflightStatus.glab.authenticated === true
  const jiraChecking = jiraStatusContextKey !== providerRuntimeContextKey || !jiraStatusChecked
  const jiraConnected = !jiraChecking && jiraStatus.connected === true
  // Null until the first status read; the setup card treats that as still checking.
  const itsaplanChecking = itsaplanStatus === null
  const itsaplanConnected = itsaplanStatus?.connected === true
  useEffect(() => {
    if (itsaplanChecking) {
      void refreshItsaplanStatus()
    }
  }, [itsaplanChecking, refreshItsaplanStatus])
  const linearChecking =
    linearStatusContextKey !== providerRuntimeContextKey || !linearStatusChecked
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
        skillInstalled: linearSkillInstalled,
        skillChecking: linearSkillLoading && !linearSkillSettled,
        skillUnverifiable: linearSkillUnverifiable,
        visible: visible.has('linear')
      },
      jira: {
        connected: jiraConnected,
        checking: jiraChecking,
        visible: visible.has('jira')
      },
      itsaplan: {
        connected: itsaplanConnected,
        checking: itsaplanChecking,
        visible: visible.has('itsaplan')
      }
    }
  }, [
    githubConnected,
    gitlabConnected,
    jiraChecking,
    jiraConnected,
    itsaplanChecking,
    itsaplanConnected,
    linearChecking,
    linearConnected,
    linearSkillInstalled,
    linearSkillLoading,
    linearSkillSettled,
    linearSkillUnverifiable,
    reviewChecking,
    reviewUnavailable,
    visibleProvidersKey
  ])
}
