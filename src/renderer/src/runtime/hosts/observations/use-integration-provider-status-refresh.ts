import { isGhAuthUnconfirmed } from '#shared/github/accounts/gh-preflight-auth'
import { useEffect } from 'react'
import { useShallow } from '@/store/shallow'
import { getLocalPreflightContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { localPreflightContextKey } from '@/runtime/hosts/preflight/local-preflight-context-key'
import {
  getEnvironmentRuntimeIdentityKey,
  useEnvironmentRuntimeContextKey
} from '@/runtime/hosts/observations/provider-runtime-context'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { appStoreActions } from '@/store/actions'

export function useIntegrationProviderStatusRefresh(
  hostScope?: SettingsHostScope,
  reviewHostScope?: SettingsHostScope
): boolean {
  const environmentId = useAppStoreKey(
    'settings',
    (settings) => settings?.activeRuntimeEnvironmentId?.trim() || null
  )
  const preflightStatusChecked = useAppStoreKey('preflightStatusChecked')
  const preflightStatusContextKey = useAppStoreKey('preflightStatusContextKey')
  const linearStatusChecked = useAppStoreKey('linearStatusChecked')
  const linearStatusContextKey = useAppStoreKey('linearStatusContextKey')
  const jiraStatusChecked = useAppStoreKey('jiraStatusChecked')
  const jiraStatusContextKey = useAppStoreKey('jiraStatusContextKey')
  const checkLinearConnection = appStoreActions.checkLinearConnection
  const checkJiraConnection = appStoreActions.checkJiraConnection
  const refreshPreflightStatus = appStoreActions.refreshPreflightStatus
  const { expectedPreflightContextKey, storePreflightRuntimeKey } = useAppStore(
    useShallow((s) => {
      const context = getLocalPreflightContext(s)
      return {
        expectedPreflightContextKey: localPreflightContextKey(context),
        storePreflightRuntimeKey: context?.runtimeContextKey
      }
    })
  )
  const reviewTarget = reviewHostScope?.target
  const storeOwnsReviewTarget =
    reviewTarget?.kind === 'environment'
      ? storePreflightRuntimeKey?.startsWith(
          `${getEnvironmentRuntimeIdentityKey(reviewTarget.environmentId)}#`
        )
      : storePreflightRuntimeKey === undefined
  const usesStorePreflight =
    !reviewHostScope || (reviewHostScope.available && storeOwnsReviewTarget === true)
  const providerRuntimeContextKey = useEnvironmentRuntimeContextKey(environmentId)
  const preflightStatusCurrent = preflightStatusContextKey === expectedPreflightContextKey
  const linearStatusCurrent = linearStatusContextKey === providerRuntimeContextKey
  const jiraStatusCurrent = jiraStatusContextKey === providerRuntimeContextKey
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
    // Recheck a provisional gh login, a signed-out CLI or an early Gitea read on reopen.
    const status = useAppStore.getState().preflightStatus
    const unconfirmed = isGhAuthUnconfirmed(status?.gh)
    if (
      usesStorePreflight &&
      status &&
      (!status.gh.authenticated ||
        unconfirmed ||
        status.gh.authRetryAt !== undefined ||
        (status.glab?.installed && !status.glab.authenticated) ||
        status.gitea?.loginShellPending)
    ) {
      void refreshPreflightStatus({ force: unconfirmed })
    }
  }, [expectedPreflightContextKey, refreshPreflightStatus, usesStorePreflight])

  useEffect(() => {
    if (!skipTaskTrackers && (!linearStatusCurrent || !linearStatusChecked)) {
      void checkLinearConnection()
    }
    if (!skipTaskTrackers && (!jiraStatusCurrent || !jiraStatusChecked)) {
      void checkJiraConnection()
    }
    if (usesStorePreflight && (!preflightStatusCurrent || !preflightStatusChecked)) {
      void refreshPreflightStatus()
    }
  }, [
    skipTaskTrackers,
    usesStorePreflight,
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
  return usesStorePreflight
}
