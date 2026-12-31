import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { isWindowsDesktopClient } from '@/lib/files/os-open/windows-path-access'
import { useEffect, useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { isConnectedRuntimeHostState } from '../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import {
  getLandingPreflightIssues,
  hasGitHubBackedProject,
  type PreflightIssue
} from './landing-preflight-issues'
import { appStoreActions } from '@/store/actions'

export function useLandingPreflightRuntime(): { preflightIssues: PreflightIssue[] } {
  const repos = useAppStoreKey('repos')
  const preflightStatus = useAppStoreKey('preflightStatus')
  const refreshPreflightStatus = appStoreActions.refreshPreflightStatus
  const invalidatePreflightStatus = appStoreActions.invalidatePreflightStatus
  const web = isWebClientLocation()
  const activeRuntimeState = useAppStoreWithHostStatuses((s, statuses) => {
    if (web && s.runtimeEnvironments.length === 0) {
      return 'no-server'
    }
    const environmentId = s.settings?.activeRuntimeEnvironmentId?.trim()
    if (!environmentId) {
      return 'local'
    }
    const runtimeStatus = statuses.get(environmentId)
    // Use transport reachability: an unverifiable probe nulls status without disconnecting the host.
    const reachability = runtimeStatus
      ? isConnectedRuntimeHostState(runtimeHostConnectionStateForEntry(runtimeStatus))
        ? 'reachable'
        : 'unreachable'
      : 'unknown'
    return `${environmentId}:${runtimeStatus?.connectionGeneration ?? 0}:${reachability}`
  })

  const hasGitHubProject = useMemo(() => hasGitHubBackedProject(repos), [repos])
  const preflightIssues = useMemo(
    () =>
      preflightStatus && activeRuntimeState !== 'no-server'
        ? getLandingPreflightIssues(preflightStatus, {
            hasGitHubBackedProject: hasGitHubProject
          })
        : [],
    [preflightStatus, hasGitHubProject, activeRuntimeState]
  )

  useEffect(() => {
    if (activeRuntimeState !== 'local' && !activeRuntimeState.endsWith(':reachable')) {
      invalidatePreflightStatus()
      return
    }

    void refreshPreflightStatus()
    // Coalesce back-to-back visibilitychange + focus events fired on the same window activation.
    let lastActiveRefreshAt = -Infinity
    const handleWindowActive = (): void => {
      if (document.visibilityState === 'visible') {
        const now = performance.now()
        if (now - lastActiveRefreshAt < 1_000) {
          return
        }
        lastActiveRefreshAt = now
        // Focus is not a start: a stopped WSL distro refuses this and is re-checked once it runs.
        void refreshPreflightStatus({
          force: true,
          reuseWslHostedCli: activeRuntimeState === 'local' && isWindowsDesktopClient()
        })
      }
    }
    document.addEventListener('visibilitychange', handleWindowActive)
    window.addEventListener('focus', handleWindowActive)
    return () => {
      document.removeEventListener('visibilitychange', handleWindowActive)
      window.removeEventListener('focus', handleWindowActive)
    }
  }, [activeRuntimeState, invalidatePreflightStatus, refreshPreflightStatus])

  useEffect(() => {
    if (preflightIssues.length === 0) {
      return
    }
    // Suspend hidden-window polling; visibility/focus handlers already force-refresh on reveal.
    return installWindowVisibilityInterval({
      run: () => {
        void refreshPreflightStatus({
          force: true,
          reuseWslHostedCli: activeRuntimeState === 'local' && isWindowsDesktopClient()
        })
      },
      runOnVisible: () => {},
      intervalMs: 30000
    })
  }, [activeRuntimeState, preflightIssues.length, refreshPreflightStatus])

  return { preflightIssues }
}
