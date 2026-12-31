import React from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  isLocalToolchainFailure,
  resolveRepoScanFailure
} from '../../../repo/toolchain/repo-scan-failure'
import { selectDetectedWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { wslHostsAvailable } from '@/runtime/hosts/wsl/use-wsl-hosts-enabled'
import {
  selectRepoOnTurnedOffWslHost,
  selectRepoStoppedWslHostDistro,
  selectRepoWslHostEnvironmentId
} from './repo-wsl-hosts-turned-off'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { useWslBridgeOfflineSubject } from '@/components/wsl-move/use-wsl-bridge-offline-distro'
import { selectWslBridgeOfflineHeaderRepo } from '@/components/wsl-move/wsl-bridge-offline'

const LazyRepoWslDistroStoppedIndicator = lazyWithRetry(
  () =>
    import('./RepoWslDistroStoppedIndicator').then((module) => ({
      default: module.RepoWslDistroStoppedIndicator
    })),
  { reloadKey: 'repo-wsl-distro-stopped-indicator' }
)

const LazyRepoWslHostsTurnedOffIndicator = lazyWithRetry(
  () =>
    import('./RepoWslHostsTurnedOffIndicator').then((module) => ({
      default: module.RepoWslHostsTurnedOffIndicator
    })),
  { reloadKey: 'repo-wsl-hosts-turned-off-indicator' }
)

const LazyRepoWslBridgeOfflineIndicator = lazyWithRetry(
  () =>
    import('./RepoWslBridgeOfflineIndicator').then((module) => ({
      default: module.RepoWslBridgeOfflineIndicator
    })),
  { reloadKey: 'repo-wsl-bridge-offline-indicator' }
)

const LazyRepoScanUnavailableBadge = lazyWithRetry(
  () =>
    import('./RepoScanUnavailableBadge').then((module) => ({
      default: module.RepoScanUnavailableBadge
    })),
  { reloadKey: 'repo-scan-unavailable-badge' }
)

/** Retain failed-scan rows with a warning and explicit retry instead of waiting for an incidental refresh. */
export function RepoScanUnavailableIndicator({
  repo,
  headerHostId,
  wslOnly = false
}: {
  repo: Repo
  /** The header's host when host sections place it; a same-id twin elsewhere never hides this one. */
  headerHostId?: string
  /** Leaves out scan failures that have nothing to do with WSL. */
  wslOnly?: boolean
}): React.JSX.Element | null {
  const detected = useAppStore((s) => selectDetectedWorktreesByRepo(s)[repo.id])
  const wslHostsTurnedOff = useAppStore((s) => selectRepoOnTurnedOffWslHost(s, repo))
  const hostId = useAppStore((s) => selectRepoWslHostEnvironmentId(s, repo))
  const stoppedHostDistro = useAppStore((s) => selectRepoStoppedWslHostDistro(s, repo))
  const offlineRepo = useAppStoreKey('repos', (repos) =>
    selectWslBridgeOfflineHeaderRepo(repos, repo, headerHostId)
  )
  const offline = useWslBridgeOfflineSubject(offlineRepo)
  const host = parseExecutionHostId(getRepoExecutionHostId(repo))
  // Offline outranks a stopped distro: starting it would bring nothing back.
  if (offline) {
    return (
      <React.Suspense fallback={null}>
        <LazyRepoWslBridgeOfflineIndicator
          repo={offlineRepo}
          distro={offline.distro}
          drive={offline.drive}
        />
      </React.Suspense>
    )
  }
  if (detected && !detected.authoritative && detected.wslDistroStopped) {
    return (
      <React.Suspense fallback={null}>
        <LazyRepoWslDistroStoppedIndicator repo={repo} notRunning={detected.wslDistroStopped} />
      </React.Suspense>
    )
  }
  // Why: a WSL host project's stop comes from main's host status; the local scanner never sees it.
  if (hostId && stoppedHostDistro) {
    return (
      <React.Suspense fallback={null}>
        <LazyRepoWslDistroStoppedIndicator
          repo={repo}
          notRunning={{ distro: stoppedHostDistro, state: 'stopped' }}
          hostEnvironmentId={hostId}
        />
      </React.Suspense>
    )
  }
  // Why: a stopped distro is the more specific explanation, so it wins over the turned-off hint.
  if (wslHostsTurnedOff && host?.kind === 'runtime' && wslHostsAvailable()) {
    return (
      <React.Suspense fallback={null}>
        <LazyRepoWslHostsTurnedOffIndicator environmentId={host.environmentId} />
      </React.Suspense>
    )
  }
  const failure = wslOnly ? null : resolveRepoScanFailure(repo, detected)
  // Why: machine-wide failures are explained once by the sidebar banner, not on every repo.
  if (!failure || isLocalToolchainFailure(failure)) {
    return null
  }
  return (
    <React.Suspense fallback={null}>
      <LazyRepoScanUnavailableBadge repo={repo} failure={failure} />
    </React.Suspense>
  )
}
