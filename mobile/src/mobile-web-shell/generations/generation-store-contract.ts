import type { MobileWebBundleManifestRead } from '../../transport/web-bundle/mobile-web-bundle-reply-schemas'
import type {
  MobileWebBundleFetchResult,
  MobileWebBundleReusableAssets
} from '../../transport/web-bundle/mobile-web-bundle-fetch'
import type { createDeferredCommits } from './generation-deferred-commits'
import type { MobileWebShellUpdateFailure } from '../update-recovery/mobile-web-shell-update-failure'

export type ActiveGeneration = {
  readonly buildId: string
  // The native view reads this tree; only the store may write it.
  readonly directory: string
  readonly manifest: MobileWebBundleManifestRead
}

export type StagedGeneration = {
  readonly hostKey: string
  readonly buildId: string
  readonly directory: string
  readonly manifest: MobileWebBundleManifestRead
}

export type GenerationStore = {
  readActiveGeneration(hostKey: string, mode?: 'inspect'): Promise<ActiveGeneration | null>
  // Name the build about to be fetched to reuse, and keep, its own assets from an earlier cut-off fetch.
  openReusableAssets(
    hostKey: string,
    fetching?: MobileWebBundleManifestRead
  ): Promise<MobileWebBundleReusableAssets>
  stageGeneration(
    hostKey: string,
    result: MobileWebBundleFetchResult,
    signal?: AbortSignal,
    reusable?: MobileWebBundleReusableAssets
  ): Promise<StagedGeneration>
  commitGeneration(staged: StagedGeneration): Promise<ActiveGeneration>
  // Commits immediately when unread; otherwise defers so live files are never deleted underneath mounted pages.
  activateStaged(staged: StagedGeneration): Promise<ActiveGeneration | null>
  // True when another mounted page still holds this host's active build and `buildId` is already staged waiting to commit.
  isDeferredForReaders(hostKey: string, buildId: string): boolean
  // Commit later: the next readActiveGeneration for this host with no readers commits it, because commit deletes the old build.
  deferCommit(staged: StagedGeneration): void
  // A mounted page reading this host's active build; release when it stops reading it.
  holdGeneration: ReturnType<typeof createDeferredCommits>['hold']
  // A release once this page may fetch the build for a deferred commit, after any page already fetching it; null when it already waits.
  claimUpdate(hostKey: string, buildId: string): Promise<(() => void) | null>
  abortStagedGeneration(staged: StagedGeneration): Promise<void>
  deleteHostCache(hostKey: string): Promise<void>
  // Best-effort Troubleshoot evidence; must never reject.
  recordUpdateFailure(failure: MobileWebShellUpdateFailure): Promise<void>
  // Oldest first; unreadable logs count as empty.
  readUpdateFailures(): Promise<readonly MobileWebShellUpdateFailure[]>
  // Key by host id so evidence outlives cached generations; never reject.
  forgetHostUpdateFailures(hostId: string): Promise<void>
}
