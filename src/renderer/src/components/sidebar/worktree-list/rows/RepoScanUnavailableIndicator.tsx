import React from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useAppStore } from '@/store/index'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  isLocalToolchainFailure,
  resolveRepoScanFailure
} from '../../../repo/toolchain/repo-scan-failure'
import { selectDetectedWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { wslHostsAvailable } from '@/runtime/hosts/wsl/use-wsl-hosts-enabled'
import {
  selectRepoOnTurnedOffWslHost,
  selectRepoStoppedWslHostId
} from './repo-wsl-hosts-turned-off'
import { selectStoppedWslDistro } from '@/runtime/hosts/wsl/wsl-host-stopped-status'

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

const LazyRepoScanUnavailableBadge = lazyWithRetry(
  () =>
    import('./RepoScanUnavailableBadge').then((module) => ({
      default: module.RepoScanUnavailableBadge
    })),
  { reloadKey: 'repo-scan-unavailable-badge' }
)

/** Retain failed-scan rows with a warning and explicit retry instead of waiting for an incidental refresh. */
export function RepoScanUnavailableIndicator({ repo }: { repo: Repo }): React.JSX.Element | null {
  const detected = useAppStore((s) => selectDetectedWorktreesByRepo(s)[repo.id])
  const wslHostsTurnedOff = useAppStore((s) => selectRepoOnTurnedOffWslHost(s, repo))
  const stoppedHostId = useAppStore((s) => selectRepoStoppedWslHostId(s, repo))
  const stoppedHostDistro = useAppStore((s) => selectStoppedWslDistro(s, stoppedHostId))
  if (detected && !detected.authoritative && detected.wslDistroStopped) {
    return (
      <React.Suspense fallback={null}>
        <LazyRepoWslDistroStoppedIndicator repo={repo} notRunning={detected.wslDistroStopped} />
      </React.Suspense>
    )
  }
  // Why: a WSL host project's stop comes from main's host status; the local scanner never sees it.
  if (stoppedHostId && stoppedHostDistro) {
    return (
      <React.Suspense fallback={null}>
        <LazyRepoWslDistroStoppedIndicator
          repo={repo}
          notRunning={{ distro: stoppedHostDistro, state: 'stopped' }}
          hostEnvironmentId={stoppedHostId}
        />
      </React.Suspense>
    )
  }
  // Why: a stopped distro is the more specific explanation, so it wins over the turned-off hint.
  if (wslHostsTurnedOff && wslHostsAvailable()) {
    return (
      <React.Suspense fallback={null}>
        <LazyRepoWslHostsTurnedOffIndicator />
      </React.Suspense>
    )
  }
  const failure = resolveRepoScanFailure(repo, detected)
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
