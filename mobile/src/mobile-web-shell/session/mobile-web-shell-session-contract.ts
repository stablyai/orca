import type { MobileWebShellFailureReason } from '../../../modules/orca-mobile-web-shell/src/load-state'
import type { MobileWebPageRoute, PageRouteRefusalVerdict } from '../routing/page-route-policy'
import type {
  MobileWebBundleCompatManifest,
  MobileWebBundleCompatVerdict,
  MobileWebBundleHostStatus
} from '../../transport/web-bundle/mobile-web-bundle-compat'
import type {
  MobileWebShellUpdateFailureCause,
  MobileWebShellUpdateFailureFacts
} from '../update-recovery/mobile-web-shell-update-failure'

export type MobileWebShellReachability = 'connected' | 'connecting' | 'unreachable'

export type MobileWebShellGates = {
  readonly statusPending: boolean
  // Unreadable includes absent/undecodable replies; their empty capabilities must not masquerade as bundle-unavailable.
  readonly statusReadable: boolean
  readonly statusRetrying?: boolean
  readonly reachability: MobileWebShellReachability
  // Unreachable, but still redialing within the attempts the UI calls connecting; absent reads as false.
  readonly retrying?: boolean
  readonly hostCapabilities: readonly string[]
  readonly hostStatus: MobileWebBundleHostStatus
}

export type MobileWebShellManifestFacts = MobileWebBundleCompatManifest & {
  readonly buildId: string
  // A download with nothing to reuse, in fetch progress's unit (each brotli copy where read, else asset bytes).
  readonly totalBytes: number
  readonly totalAssets: number
  // Older desktops omit routes and serve none.
  readonly routes: readonly MobileWebPageRoute[] | undefined
}

export type CachedGeneration = {
  readonly buildId: string
  readonly directory: string
  readonly totalBytes: number
  readonly routes: readonly MobileWebPageRoute[] | undefined
  // Use the persisted bytes’ required compat fields when a reachable host judges cache; invalid manifests never become CachedGeneration.
  readonly compat: MobileWebBundleCompatManifest
}

export type MobileWebShellBlockedVerdict =
  | Extract<MobileWebBundleCompatVerdict, { kind: 'blocked' }>
  | PageRouteRefusalVerdict
  | { readonly kind: 'blocked'; readonly reason: 'bundle-swap-deferred' }

// page-fault fails as itself only after paint, once per build: those bytes rendered, so Try again keeps the cache.
export type MobileWebShellReportedFailure =
  | Exclude<MobileWebShellFailureReason, 'page-too-old'>
  | 'host-profile-unreadable'
  | 'page-fault'

export type MobileWebShellFailureCause =
  | MobileWebShellReportedFailure
  | 'download-failed'
  | 'status-unreadable'

export type MobileWebShellOpenFailureDetailKind = 'document-load-deadline' | 'page-ready-deadline'

// Show a transient notice beside a running fallback after manifest/asset refusal; neither failure proves newer bytes exist. Reentering the flow asks again.
export type MobileWebShellUpdateNotice = 'update-failed'

export type MobileWebShellSessionState =
  | { readonly kind: 'checking' }
  | {
      readonly kind: 'fetching'
      readonly completedAssets: number
      readonly totalAssets: number
      readonly receivedBytes: number
      readonly totalBytes: number
    }
  // Only download activation counts as a landed update; opening cache does not.
  | { readonly kind: 'activating'; readonly source: 'download' | 'cache' }
  | {
      readonly kind: 'ready'
      readonly generationDirectory: string
      readonly sessionId: string
      readonly buildId: string
      readonly totalBytes: number
      readonly elapsedMs: number
      // The document's own window, judged against every new connection's status.
      readonly compat: MobileWebBundleCompatManifest
    }
  // Neither app alone can be blamed when the path is unknown locally or its manifest pattern is unreadable.
  | { readonly kind: 'route-unavailable' }
  | { readonly kind: 'wall'; readonly verdict: MobileWebShellBlockedVerdict }
  | {
      readonly kind: 'failed'
      readonly reason: MobileWebShellFailureCause
      readonly retriedOnce: boolean
      readonly buildId?: string
      readonly detailKind?: MobileWebShellOpenFailureDetailKind
      readonly detail?: string
      // True when Retry confirmed the host still serves the exact same failed build and reopening it failed again.
      readonly sameBuildFailed?: boolean
      // First post-paint page fault keeps cached bytes on Retry (checking manifest only) before allowing a redownload.
      readonly preserveCacheOnRetry?: boolean
    }
  | { readonly kind: 'offline' }

export type MobileWebShellSessionEffect =
  // Sweep all hosts before opening this cache; remain lazy so disabling the feature cannot sweep at app launch.
  | { readonly kind: 'open-cache' }
  | { readonly kind: 'read-manifest' }
  | { readonly kind: 'download' }
  // Download behind a running page; it commits at a later open-cache once no page reads the old build.
  | { readonly kind: 'stage-update' }
  | {
      readonly kind: 'open-generation'
      readonly directory: string
      readonly buildId: string
      readonly totalBytes: number
    }
  | { readonly kind: 'delete-cache' }
  // A reclaimed renderer reloaded off screen would only be reclaimed again, so it waits for the foreground.
  | { readonly kind: 'remount'; readonly inForeground?: true }
  // Stamp expiry with its flow; arming either deadline replaces the armed one, so the runner owns timing without deciding recovery.
  | { readonly kind: 'await-page-ready' }
  // A refused/uncommitted local load may report nothing; only the deadline can end it.
  | { readonly kind: 'await-document-load' }
  // A ready page makes both deadlines moot; left armed they outlive the document they guard.
  | { readonly kind: 'cancel-deadlines' }
  // Persist on-device evidence for Troubleshoot because release builds forward no console output.
  | { readonly kind: 'record-update-failure'; readonly failure: MobileWebShellUpdateFailureFacts }
  | { readonly kind: 'forget-update-failures' }

// Drop effect results from superseded flows so late failures cannot replace a running workspace. View events apply only to the mounted generation; gates/retry arrive outside the flow.
export type MobileWebShellSessionEvent =
  | { readonly type: 'gates-changed'; readonly gates: MobileWebShellGates }
  | {
      readonly type: 'cache-read'
      readonly flow: number
      readonly generation: CachedGeneration | null
      readonly manifestFirst?: boolean
    }
  | {
      readonly type: 'manifest-read'
      readonly flow: number
      readonly manifest: MobileWebShellManifestFacts
    }
  | {
      readonly type: 'fetch-progress'
      readonly flow: number
      readonly completedAssets: number
      readonly totalAssets: number
      readonly receivedBytes: number
      readonly totalBytes: number
    }
  | { readonly type: 'download-staged'; readonly flow: number }
  // The downloaded build was staged safely, but another mounted page still holds the old build and refused to swap.
  | { readonly type: 'download-deferred'; readonly flow: number }
  | {
      readonly type: 'activated'
      readonly flow: number
      readonly generationDirectory: string
      readonly sessionId: string
      readonly buildId: string
      readonly totalBytes: number
      readonly elapsedMs: number
    }
  | { readonly type: 'remounted'; readonly flow: number; readonly sessionId: string }
  | {
      readonly type: 'download-failed'
      readonly flow: number
      readonly cause: MobileWebShellUpdateFailureCause
    }
  | {
      readonly type: 'shell-failed'
      readonly reason: MobileWebShellReportedFailure
      // The OS took the renderer while Orca was off screen or for memory; the page is not at fault.
      readonly reclaimed?: boolean
      // Short, path-masked diagnostic detail (for example a page fault error summary).
      readonly detail?: string
    }
  | { readonly type: 'retry-pressed' }
  // The loaded document's build does not support this route's parameters (e.g. a relayed group room on an older desktop bundle).
  | { readonly type: 'route-unsupported' }
  | { readonly type: 'document-started' }
  | { readonly type: 'document-loaded' }
  // Ready proves page code ran, not that a tree painted.
  | { readonly type: 'page-ready' }
  | { readonly type: 'page-painted' }
  // Document resets explicitly clear Back claims; never infer relinquishment from silence.
  | { readonly type: 'page-back-claim'; readonly claimed: boolean }
  | { readonly type: 'page-ready-deadline'; readonly flow: number }
  | { readonly type: 'document-load-deadline'; readonly flow: number }
  | { readonly type: 'layout-changed'; readonly wide: boolean }
  // The app came back from the background: ask the host for a newer build once it answers.
  | { readonly type: 'app-resumed' }
  // Every page reading this host's build agreed to reload, and a newer build waits to commit.
  | { readonly type: 'update-swap' }

// Keep retry/remount latches outside state because they must survive checking/ready replacements.
export type MobileWebShellSession = {
  readonly routePathname: string
  // Unknown catch-all routes cannot prove the desktop is outdated; a listed route this shell cannot grant still proves the app is.
  readonly appNamesRoute: boolean
  // Wide serving requires canOwnHostArea; the owning host route combines served routes’ grants.
  readonly wide: boolean
  readonly routes: readonly MobileWebPageRoute[] | undefined
  readonly ownsHostArea: boolean
  readonly pageRoutes: readonly string[]
  // Carry each route’s declared grants so local hops can be checked against the current session’s authority.
  readonly pageRouteGrants: readonly { pathname: string; grants: readonly string[] }[]
  // Init uses this route’s effective grants, or the combined grants when it owns the host area.
  readonly routeGrants: readonly string[]
  readonly state: MobileWebShellSessionState
  readonly retriedOnce: boolean
  // Renderer loss and page failure each get one remount; neither spends the other's.
  readonly remountedOnce: boolean
  // A loss the OS reclaimed gets one free remount per painted document, so a hidden crash loop still reaches the budget.
  readonly reclaimedOnce: boolean
  readonly pageRemountedOnce: boolean
  // Reset document facts on every new document; the previous page’s ready cannot prove this one ran.
  readonly pageReady: boolean
  readonly pagePainted: boolean
  readonly documentLoaded: boolean
  // Clear with document state so stale sheets cannot retain Back claims.
  readonly pageBackClaimed: boolean
  readonly gates: MobileWebShellGates | null
  readonly cached: CachedGeneration | null
  // Clear on flow entry so the notice cannot outlive the fallback it explains.
  readonly updateNotice: MobileWebShellUpdateNotice | null
  readonly requestedBuildId: string | null
  // The offered build's window; the download fetches exactly the manifest read, so it is the activated build's.
  readonly requestedCompat: MobileWebBundleCompatManifest | null
  // An open verdict reached this flow's document: from then on it may have talked, so a blocked verdict walls rather than reloads.
  readonly verdicted: boolean
  // A resume asked for a newer build while the host was not answering; the next open verdict asks.
  readonly resumeCheckDue?: boolean
  // Try again after an open failure asks the host before reopening cache, so a fixed build replaces the failing one.
  readonly manifestFirst: boolean
  // The build whose painted page already faulted; a repeat may be a damaged lazy chunk, allowing one fresh redownload if unverified.
  readonly pageFaultBuildId: string | null
  // Build freshly downloaded and SHA-256 verified in this session; Retry must never wipe and redownload the same bytes.
  readonly verifiedDownloadBuildId: string | null
  // Build whose cache this session already deleted for a redownload; a later generation-unreadable on it stops instead of deleting again.
  readonly repairedGenerationBuildId: string | null
  // Retry allowed one fresh redownload of this previously-cached build only if the host manifest still serves it.
  readonly redownloadBuildId: string | null
  // Failed build currently being retried without redownload; if the host still serves it and it fails again, surface sameBuildFailed.
  readonly retryingSameBuildId: string | null
  // Manifest check confirmed the host still serves the same failed build and we reopened its verified local copy.
  readonly sameBuildReopened: boolean
  // Latest build id confirmed as currently served by the host manifest in this session.
  readonly confirmedHostBuildId: string | null
  // Build id whose document already refused this route as unsupported; never reopen it from cache or loop on fallback.
  readonly unsupportedBuildId: string | null
  // Stamp effects/results with the incremented flow to reject superseded work.
  readonly flow: number
}

// Stamp every effect with the resulting session.flow so its completion can be matched.
export type MobileWebShellStep = {
  readonly session: MobileWebShellSession
  readonly effects: readonly MobileWebShellSessionEffect[]
}
