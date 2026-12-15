import { useMemo } from 'react'
import { useScopedJiraConnection } from '@/components/integrations/task-trackers/jira-integration-card'
import { useScopedLinearConnection } from '@/components/integrations/task-trackers/linear-integration-card'
import { usePickedPreflightCardStatuses } from '@/components/integrations/source-control/source-control-preflight-card-status'
import {
  useLinearAgentSkillSetup,
  type LinearAgentSkillSetupState
} from '@/hooks/skills/installation/use-linear-agent-skill-setup'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useIntegrationProviderStatusRefresh } from '@/runtime/hosts/observations/use-integration-provider-status-refresh'
import { getLocalPreflightContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { localPreflightContextKey } from '@/runtime/hosts/preflight/local-preflight-context-key'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'
import type { TaskProvider } from '../../../../../shared/work-items/task-providers'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import type { TaskProviderReadiness } from './task-source-setup-state'

export function useTaskSourceProviderSetup(
  visibleProviders: readonly TaskProvider[],
  hostScope?: SettingsHostScope
): {
  readinessByProvider: Record<TaskProvider, TaskProviderReadiness>
  linearConnection: ReturnType<typeof useScopedLinearConnection>
  jiraConnection: ReturnType<typeof useScopedJiraConnection>
  linearSkillSetup: LinearAgentSkillSetupState
  reviewUnreachableNote: string | null
  retryReviewConnection: () => void
} {
  const preflightStatus = useAppStoreKey('preflightStatus')
  const preflightStatusChecked = useAppStoreKey('preflightStatusChecked')
  const preflightStatusContextKey = useAppStoreKey('preflightStatusContextKey')
  const preflightStatusError = useAppStoreKey('preflightStatusError')
  const preflightStatusLoading = useAppStoreKey('preflightStatusLoading')
  const expectedPreflightContextKey = useAppStore((s) =>
    localPreflightContextKey(getLocalPreflightContext(s))
  )
  const refreshPreflightStatus = appStoreActions.refreshPreflightStatus

  const reviewHostScope = isWebClientLocation() ? undefined : hostScope
  const usesStorePreflight = useIntegrationProviderStatusRefresh(hostScope, reviewHostScope)
  const pickedPreflight = usePickedPreflightCardStatuses(
    usesStorePreflight ? undefined : reviewHostScope
  )
  const linearConnection = useScopedLinearConnection(hostScope)
  const jiraConnection = useScopedJiraConnection(hostScope)
  const linearSkillSetup = useLinearAgentSkillSetup(hostScope)

  const preflightCurrent = preflightStatusContextKey === expectedPreflightContextKey
  const reviewChecking = pickedPreflight
    ? !pickedPreflight.unavailable && pickedPreflight.statuses.ghStatus === 'checking'
    : preflightStatusLoading || !preflightStatusChecked || !preflightCurrent
  // Failed preflight retains stale status; reject it so Task Sources agrees with Integrations.
  const reviewUnavailable = pickedPreflight
    ? pickedPreflight.unavailable
    : !reviewChecking && preflightStatusError !== null
  const reviewReadyForConnection = !reviewChecking && !reviewUnavailable
  const githubConnected = pickedPreflight
    ? reviewReadyForConnection && pickedPreflight.statuses.ghStatus === 'connected'
    : reviewReadyForConnection &&
      preflightStatus?.gh?.installed === true &&
      preflightStatus.gh.authenticated === true
  const gitlabConnected = pickedPreflight
    ? reviewReadyForConnection && pickedPreflight.statuses.glabStatus === 'connected'
    : reviewReadyForConnection &&
      preflightStatus?.glab?.installed === true &&
      preflightStatus.glab.authenticated === true
  const linearUnavailable = linearConnection.unreachableNote !== null
  const jiraUnavailable = jiraConnection.unreachableNote !== null
  // Normalization returns a new array, so memoize by provider contents.
  const visibleProvidersKey = visibleProviders.join(',')

  const readinessByProvider = useMemo(() => {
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
        connected: linearConnection.connected,
        checking: linearConnection.checking,
        unavailable: linearUnavailable,
        skillInstalled: linearSkillSetup.skillInstalled,
        skillChecking: linearSkillSetup.skillChecking,
        skillUnverifiable: linearSkillSetup.skillUnverifiable,
        visible: visible.has('linear')
      },
      jira: {
        connected: jiraConnection.connected,
        checking: jiraConnection.checking,
        unavailable: jiraUnavailable,
        visible: visible.has('jira')
      }
    }
  }, [
    githubConnected,
    gitlabConnected,
    jiraConnection.checking,
    jiraConnection.connected,
    jiraUnavailable,
    linearConnection.checking,
    linearConnection.connected,
    linearSkillSetup.skillChecking,
    linearSkillSetup.skillInstalled,
    linearSkillSetup.skillUnverifiable,
    linearUnavailable,
    reviewChecking,
    reviewUnavailable,
    visibleProvidersKey
  ])

  const retryReviewConnection = pickedPreflight
    ? pickedPreflight.refresh
    : () => {
        void refreshPreflightStatus({ force: true, wakeWslDistro: true })
      }

  return {
    readinessByProvider,
    linearConnection,
    jiraConnection,
    linearSkillSetup,
    reviewUnreachableNote: pickedPreflight?.unreachableNote ?? null,
    retryReviewConnection
  }
}
