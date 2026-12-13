import { useEffect } from 'react'
import { getLocalPreflightContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { localPreflightContextKey } from '@/runtime/hosts/preflight/local-preflight-context-key'
import {
  getEnvironmentRuntimeIdentityKey,
  useEnvironmentRuntimeContextKey
} from '@/runtime/hosts/observations/provider-runtime-context'
import type { SettingsHostScope } from '@/components/settings/host-scope/settings-host-scope'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'

export function useIntegrationProviderStatusRefresh(hostScope?: SettingsHostScope): void {
  const environmentId = useAppStore((s) => s.settings?.activeRuntimeEnvironmentId?.trim() || null)
  const preflightStatusChecked = useAppStore((s) => s.preflightStatusChecked)
  const preflightStatusContextKey = useAppStore((s) => s.preflightStatusContextKey)
  const linearStatusChecked = useAppStore((s) => s.linearStatusChecked)
  const linearStatusContextKey = useAppStore((s) => s.linearStatusContextKey)
  const jiraStatusChecked = useAppStore((s) => s.jiraStatusChecked)
  const jiraStatusContextKey = useAppStore((s) => s.jiraStatusContextKey)
  const itsaplanStatusChecked = useAppStore((s) => s.itsaplanStatus !== null)
  const itsaplanStatusContextKey = useAppStore((s) => s.itsaplanStatusContextKey)
  const refreshItsaplanStatus = appStoreActions.refreshItsaplanStatus
  const checkLinearConnection = appStoreActions.checkLinearConnection
  const checkJiraConnection = appStoreActions.checkJiraConnection
  const refreshPreflightStatus = appStoreActions.refreshPreflightStatus
  const expectedPreflightContextKey = useAppStore((s) =>
    localPreflightContextKey(getLocalPreflightContext(s))
  )
  const providerRuntimeContextKey = useEnvironmentRuntimeContextKey(environmentId)
  const preflightStatusCurrent = preflightStatusContextKey === expectedPreflightContextKey
  const linearStatusCurrent = linearStatusContextKey === providerRuntimeContextKey
  const jiraStatusCurrent = jiraStatusContextKey === providerRuntimeContextKey
  const itsaplanStatusCurrent = itsaplanStatusContextKey === providerRuntimeContextKey
  const pickedIdentity = hostScope?.available
    ? getEnvironmentRuntimeIdentityKey(
        hostScope.target.kind === 'environment' ? hostScope.target.environmentId : null
      )
    : null
  // When Integrations shows another host, task-tracker cards read that host directly.
  const skipTaskTrackers =
    hostScope !== undefined &&
    (pickedIdentity === null || !providerRuntimeContextKey.startsWith(`${pickedIdentity}#`))

  useEffect(() => {
    // Reopening re-asks only while a CLI is not signed in, so an outside sign-in shows up and a ready card never re-probes.
    const status = useAppStore.getState().preflightStatus
    if (
      status &&
      (!status.gh.authenticated || (status.glab?.installed && !status.glab.authenticated))
    ) {
      void refreshPreflightStatus()
    }
  }, [expectedPreflightContextKey, refreshPreflightStatus])

  useEffect(() => {
    if (!skipTaskTrackers && (!linearStatusCurrent || !linearStatusChecked)) {
      void checkLinearConnection()
    }
    if (!skipTaskTrackers && (!jiraStatusCurrent || !jiraStatusChecked)) {
      void checkJiraConnection()
    }
    if (!skipTaskTrackers && (!itsaplanStatusCurrent || !itsaplanStatusChecked)) {
      void refreshItsaplanStatus()
    }
    if (!preflightStatusCurrent || !preflightStatusChecked) {
      void refreshPreflightStatus()
    }
  }, [
    itsaplanStatusChecked,
    itsaplanStatusContextKey,
    itsaplanStatusCurrent,
    refreshItsaplanStatus,
    skipTaskTrackers,
    checkJiraConnection,
    checkLinearConnection,
    jiraStatusChecked,
    jiraStatusCurrent,
    jiraStatusContextKey,
    linearStatusChecked,
    linearStatusCurrent,
    linearStatusContextKey,
    expectedPreflightContextKey,
    preflightStatusChecked,
    preflightStatusContextKey,
    preflightStatusCurrent,
    providerRuntimeContextKey,
    refreshPreflightStatus
  ])
}
