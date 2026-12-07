import { useEffect } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { getLocalPreflightContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { localPreflightContextKey } from '@/runtime/hosts/preflight/local-preflight-context-key'
import {
  getEnvironmentRuntimeIdentityKey,
  getProviderRuntimeContextKey,
  useProviderRuntimeSessionGeneration
} from '@/runtime/hosts/observations/provider-runtime-context'
import type { SettingsHostScope } from '@/components/settings/host-scope/settings-host-scope'
import { recomputeOn } from '@/lib/recompute-on'
import { useAppStore } from '@/store/index'

export function useIntegrationProviderStatusRefresh(
  hostScope?: SettingsHostScope,
  reviewHostScope?: SettingsHostScope
): boolean {
  const settings = useAppStore((s) => s.settings)
  const preflightStatusChecked = useAppStore((s) => s.preflightStatusChecked)
  const preflightStatusContextKey = useAppStore((s) => s.preflightStatusContextKey)
  const linearStatusChecked = useAppStore((s) => s.linearStatusChecked)
  const linearStatusContextKey = useAppStore((s) => s.linearStatusContextKey)
  const jiraStatusChecked = useAppStore((s) => s.jiraStatusChecked)
  const jiraStatusContextKey = useAppStore((s) => s.jiraStatusContextKey)
  const checkLinearConnection = useAppStore((s) => s.checkLinearConnection)
  const checkJiraConnection = useAppStore((s) => s.checkJiraConnection)
  const refreshPreflightStatus = useAppStore((s) => s.refreshPreflightStatus)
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
  const providerRuntimeSessionGeneration = useProviderRuntimeSessionGeneration()
  const providerRuntimeContextKey = recomputeOn([providerRuntimeSessionGeneration], () =>
    getProviderRuntimeContextKey(settings)
  )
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
    // Reopening re-asks only while a CLI is not signed in, so an outside sign-in shows up and a ready card never re-probes.
    const status = useAppStore.getState().preflightStatus
    if (
      usesStorePreflight &&
      status &&
      (!status.gh.authenticated || (status.glab?.installed && !status.glab.authenticated))
    ) {
      void refreshPreflightStatus()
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
