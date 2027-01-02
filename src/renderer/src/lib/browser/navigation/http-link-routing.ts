import {
  isRemoteLoopbackHttpLink,
  openOwnedSystemHttpLink,
  localhostLabelRouteForHttpLink,
  openLabeledLocalhostLink
} from './http-link-localhost-route'
import type {
  LocalhostLinkRepo,
  LocalhostLinkProject,
  LocalhostLinkWorktree
} from './http-link-localhost-route'
import {
  captureLinkOpenIntent,
  canOpenLinkInSourceGroup
} from '../../links/placement/link-open-intent'
import type { LinkOpenIntent, LinkSourceState } from '../../links/placement/link-open-intent'
import { showBrowserOpenFailure } from '../workspace/workspace-browser-open-failure-toast'
import { isFloatingWorkspaceId } from '../../../../../shared/workspace/identity/floating-workspace-worktree'
import { reselectWorkspaceKeepingHost } from '../../workspace/ownership/active-workspace-host'
import { captureBrowserLinkReveal } from './browser-link-reveal'
import type { BrowserLinkSelectionSubscriber } from './browser-link-reveal'
import {
  isHttpLinkBackgroundOpen,
  openLocalHttpLinkTab,
  prepareRemoteHttpLinkTab,
  resolveHttpLinkBrowserPlacement,
  showWorkspaceTabs
} from './http-link-browser-placement'
import type { HttpLinkBrowserTabState } from './http-link-browser-placement'
import { resolveModifierRouting } from './http-link-modifier-routing'
import type { WorkspacePortScanResult } from '../../../../../shared/workspace/ports/workspace-ports'
import type { AppState } from '@/store/types'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { opensLinksAsTab } from '../../../../../shared/browser/navigation/browser-link-opening-settings'
import { redactKagiSessionToken } from '#shared/browser/navigation/browser-url'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { OpenHttpLinkOptions, WorkspaceHttpLinkBrowserOpener } from './http-link-destinations'
import { settleHttpLinkBrowserOpen } from './http-link-browser-completion'

export type HttpLinkSourceOwner =
  | { kind: 'local' }
  | { kind: 'runtime'; runtimeEnvironmentId: string; executionHostId?: ExecutionHostId }
  | { kind: 'ssh'; connectionId: string }
  | { kind: 'unknown' }

export type HttpLinkStoreState = HttpLinkBrowserTabState & {
  unifiedTabsByWorktree?: LinkSourceState['unifiedTabsByWorktree']
  groupsByWorktree?: AppState['groupsByWorktree']
  layoutByWorktree?: AppState['layoutByWorktree']
  settings?: Partial<
    Pick<
      GlobalSettings,
      | 'openLinksInAppInBackground'
      | 'openLinksInAppPlacement'
      | 'openLinksInApp'
      | 'openLinksInAppModifierInverts'
      | 'activeRuntimeEnvironmentId'
      | 'localhostWorktreeLabelsEnabled'
    >
  > | null
  setActiveWorktree: (worktreeId: string, executionHostId?: ExecutionHostId) => void
  activeWorktreeId?: string | null
  activeWorkspaceExecutionHostId?: ExecutionHostId | null
  repos?: readonly LocalhostLinkRepo[]
  projects?: readonly LocalhostLinkProject[]
  worktreesByRepo?: Record<string, LocalhostLinkWorktree[]>
  allWorktrees?: () => LocalhostLinkWorktree[]
  workspacePortScan?: { result: WorkspacePortScanResult } | null
  workspacePortScansByKey?: Record<string, WorkspacePortScanResult>
}

export type HttpLinkGroupActionRequest = {
  workspaceId: string
  sourceTabId?: string | null
  url?: string
  sourceOwner?: HttpLinkSourceOwner
}
let groupActionAvailability: ((request: HttpLinkGroupActionRequest) => boolean) | null = null
export function registerHttpLinkGroupActionAvailability(
  check: (request: HttpLinkGroupActionRequest) => boolean
): void {
  groupActionAvailability = check
}

// Inject store access to break editor-slice → HTTP routing → store initialization cycles.
let storeAccessor: (() => HttpLinkStoreState) | null = null
let storeSubscriber: BrowserLinkSelectionSubscriber | undefined
let workspaceHttpLinkBrowserOpener: WorkspaceHttpLinkBrowserOpener | null = null

export function registerHttpLinkStoreAccessor(
  fn: () => HttpLinkStoreState,
  subscribe?: BrowserLinkSelectionSubscriber
): void {
  storeAccessor = fn
  storeSubscriber = subscribe
}

export function registerWorkspaceHttpLinkBrowserOpener(
  fn: WorkspaceHttpLinkBrowserOpener | null
): void {
  workspaceHttpLinkBrowserOpener = fn
}

export function httpLinkModifierInverts(): boolean {
  return storeAccessor?.().settings?.openLinksInAppModifierInverts === true
}

export function captureHttpLinkIntent(
  workspaceId: string,
  sourceTabId?: string | null,
  explicitSourceGroup = false
): LinkOpenIntent | null {
  const state = storeAccessor?.()
  return state
    ? captureLinkOpenIntent(state, workspaceId, sourceTabId, { explicitSourceGroup })
    : null
}

export function canHttpLinkOpenInSourceGroup(
  workspaceId: string,
  sourceTabId?: string | null,
  url?: string,
  sourceOwner?: HttpLinkSourceOwner
): boolean {
  const state = storeAccessor?.()
  // A plain click already opens in the source group, so the explicit action would repeat it.
  if (
    opensLinksAsTab(state?.settings) ||
    (groupActionAvailability &&
      !groupActionAvailability({ workspaceId, sourceTabId, url, sourceOwner }))
  ) {
    return false
  }
  return state ? canOpenLinkInSourceGroup(state, workspaceId, sourceTabId) : false
}

/** The one renderer route to the system browser for an address already resolved for it. */
export async function openSystemHttpLink(url: string): Promise<void> {
  await openSystemHttpLinkReportingOutcome(url)
}

/** openSystemHttpLink for a caller that reports success: false when the launch failed, which it
 *  has already reported. */
export async function openSystemHttpLinkReportingOutcome(url: string): Promise<boolean> {
  try {
    await window.api.shell.openUrl(redactKagiSessionToken(url))
    return true
  } catch {
    showBrowserOpenFailure(null)
    return false
  }
}

/** Open a validated local web-document `file:` URL in the system default browser (desktop only). */
export async function openLocalBrowserFileInSystemBrowser(url: string): Promise<boolean> {
  const opener = window.api.shell.openLocalBrowserFile
  if (!opener) {
    return false
  }
  try {
    const opened = await opener(url)
    if (!opened) {
      showBrowserOpenFailure(null)
    }
    return opened
  } catch {
    showBrowserOpenFailure(null)
    return false
  }
}

export type HttpLinkDestination = 'orca-browser' | 'system-browser' | 'none'

// Route only external http(s); file/markdown targets stay with resolveMarkdownLinkTarget. Modifier-held resolves the user’s Shift choice; forceSystemBrowser is unconditional.
export function openHttpLink(url: string, opts: OpenHttpLinkOptions = {}): HttpLinkDestination {
  // Ownerless legacy callers retain their default-server classification without asserting an owner.
  const ownerlessRemoteActive =
    !opts.sourceOwner && Boolean(storeAccessor?.()?.settings?.activeRuntimeEnvironmentId?.trim())
  return executeHttpLink(url, opts, ownerlessRemoteActive)
}

export function openOwnedHttpLink(
  url: string,
  opts: OpenHttpLinkOptions & { sourceOwner: HttpLinkSourceOwner }
): HttpLinkDestination {
  return executeHttpLink(url, opts, false)
}

function executeHttpLink(
  url: string,
  opts: OpenHttpLinkOptions,
  remoteRuntimeActive: boolean
): HttpLinkDestination {
  if (opts.linkContext?.isCurrentRequest?.() === false) {
    return 'none'
  }
  const { worktreeId, allowRemoteInApp, forceSystemBrowser, forceInApp, sourceOwner } = opts
  if (sourceOwner?.kind === 'unknown') {
    return 'none'
  }
  const state = storeAccessor?.()
  const effectiveSourceOwner = sourceOwner
  const sourceIsLocal = effectiveSourceOwner
    ? effectiveSourceOwner.kind === 'local'
    : !remoteRuntimeActive
  const openLinksInApp = state?.settings?.openLinksInApp === true
  // A client fallback tab browses from this desktop, so it cannot reach the owner's loopback either.
  const prefersOrca =
    openLinksInApp ||
    (!opts.allowClientBrowserFallback &&
      isRemoteLoopbackHttpLink(url, effectiveSourceOwner, worktreeId))
  const modifier = resolveModifierRouting(
    Boolean(opts.modifierHeld),
    prefersOrca,
    httpLinkModifierInverts()
  )
  const wantsOrca =
    !forceSystemBrowser &&
    !modifier.wantsSystemBrowser &&
    Boolean(worktreeId) &&
    (forceInApp || prefersOrca || modifier.wantsOrca)

  if (
    wantsOrca &&
    allowRemoteInApp &&
    worktreeId &&
    (effectiveSourceOwner?.kind === 'runtime' ||
      effectiveSourceOwner?.kind === 'ssh' ||
      (!effectiveSourceOwner && remoteRuntimeActive))
  ) {
    if (workspaceHttpLinkBrowserOpener && state) {
      const foreground = opts.linkContext?.foreground === true
      const fields = foreground
        ? resolveHttpLinkBrowserPlacement(state, worktreeId)
        : prepareRemoteHttpLinkTab(state, worktreeId)
      if (foreground) {
        showWorkspaceTabs(state, worktreeId)
      }
      const reveal = captureBrowserLinkReveal(
        () => storeAccessor?.() ?? state,
        storeSubscriber,
        opts.linkContext?.canReveal
      )
      const opening = workspaceHttpLinkBrowserOpener({
        workspaceId: worktreeId,
        url,
        intent: { kind: 'url' },
        ...fields,
        linkContext: { linkIntent: null, ...opts.linkContext, canReveal: reveal.canReveal },
        ...(opts.allowClientBrowserFallback ? { allowClientBrowserFallback: true } : {}),
        // Why: only links that already open in Orca may use a "This device" SSH host's desktop tab.
        ...(openLinksInApp ? { allowSshDeviceBrowser: true } : {}),
        ...(effectiveSourceOwner?.kind === 'runtime'
          ? { expectedRuntimeEnvironmentId: effectiveSourceOwner.runtimeEnvironmentId }
          : effectiveSourceOwner?.kind === 'ssh'
            ? { expectedSshConnectionId: effectiveSourceOwner.connectionId }
            : {})
      })
      settleHttpLinkBrowserOpen(
        opening,
        reveal,
        !foreground && isHttpLinkBackgroundOpen(state),
        opts.onBrowserOpenComplete
      )
      return 'orca-browser'
    }
    return 'none'
  }

  if (wantsOrca && sourceIsLocal && worktreeId && state) {
    const getState = () => storeAccessor?.() ?? state
    const reveal = captureBrowserLinkReveal(getState, storeSubscriber, opts.linkContext?.canReveal)
    const openLocal = (chosenUrl: string): void => {
      if (opts.linkContext?.isCurrentRequest?.() === false) {
        reveal.dispose()
        return
      }
      if (workspaceHttpLinkBrowserOpener) {
        const opening = workspaceHttpLinkBrowserOpener({
          workspaceId: worktreeId,
          url: chosenUrl,
          intent: { kind: 'url' },
          linkContext: { linkIntent: null, ...opts.linkContext, canReveal: reveal.canReveal },
          ...(isHttpLinkBackgroundOpen(state)
            ? { focusOnCreate: false, selectWorktree: false }
            : {})
        })
        settleHttpLinkBrowserOpen(
          opening,
          reveal,
          opts.onBrowserOpenComplete ? isHttpLinkBackgroundOpen(state) : false,
          opts.onBrowserOpenComplete
        )
        return
      }
      const activate = !isHttpLinkBackgroundOpen(state) && reveal.canReveal()
      reveal.dispose()
      if (activate && !isFloatingWorkspaceId(worktreeId)) {
        reselectWorkspaceKeepingHost(state, worktreeId)
      }
      openLocalHttpLinkTab(getState(), worktreeId, chosenUrl, undefined, activate)
    }
    const localhostRoute = localhostLabelRouteForHttpLink(url, state, sourceOwner)
    if (localhostRoute) {
      void openLabeledLocalhostLink(url, localhostRoute, openLocal)
    } else {
      openLocal(url)
    }
    return 'orca-browser'
  }

  const localhostRoute = state ? localhostLabelRouteForHttpLink(url, state, sourceOwner) : null
  if (localhostRoute) {
    void openLabeledLocalhostLink(url, localhostRoute, (labeledUrl) => {
      if (opts.linkContext?.isCurrentRequest?.() !== false) {
        void openSystemHttpLink(labeledUrl)
      }
    })
  } else {
    openOwnedSystemHttpLink(url, effectiveSourceOwner, worktreeId, openSystemHttpLink)
  }
  return 'system-browser'
}

export async function resolveLocalhostHttpLinkDisplayUrl(
  url: string,
  sourceOwner?: HttpLinkSourceOwner
): Promise<string | null> {
  const state = storeAccessor?.()
  if (!state) {
    return null
  }
  // Resolve hover and click through the same route so remote loopback cannot borrow a local workspace label.
  const localhostRoute = localhostLabelRouteForHttpLink(url, state, sourceOwner)
  if (!localhostRoute) {
    return null
  }
  try {
    const result = await window.api.localhostWorktreeLabels.register(localhostRoute)
    return result.url
  } catch {
    return null
  }
}
