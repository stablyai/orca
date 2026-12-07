import { showLinkOpenInGroupRefusedToast } from '@/components/terminal-pane/links/files/terminal-file-open-in-group-toast'
import { beginLinkOpenRequest } from '../../links/link-open-request'
import { translate } from '@/i18n/i18n'
import {
  openHttpLink,
  captureHttpLinkIntent,
  canHttpLinkOpenInSourceGroup,
  onceAdmission
} from '@/lib/browser/navigation/http-link-routing'
import { isRemoteLoopbackHttpLink } from '@/lib/browser/navigation/http-link-localhost-route'
import { isDesktopLocalhostLink } from '@/lib/links/preferences/http-link-mode'
import type {
  HttpLinkAdmission,
  HttpLinkSourceOwner
} from '@/lib/browser/navigation/http-link-routing'
import type { LinkOpenIntent } from '../../links/placement/link-open-intent'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { BrowserLinkOpenContext } from './browser-link-destination'
import type { HttpLinkBrowserRequestFields } from './http-link-browser-placement'
import type { Translate } from '@/i18n/use-translate'

export type OpenHttpLinkOptions = {
  worktreeId?: string | null
  /** Opt-in for routing a remote-owned source through its managed browser. */
  allowRemoteInApp?: boolean
  /** Preserve a source surface's existing desktop-browser provider for remote documents. */
  allowClientBrowserFallback?: boolean
  /** Unconditional: always use the system browser regardless of settings. */
  forceSystemBrowser?: boolean
  /** Unconditional for local sources: open inside Orca regardless of settings. */
  forceInApp?: boolean
  /** Treat this link as if links open in Orca (desktop localhost links); force flags still win. */
  preferInApp?: boolean
  /** The Shift escape-hatch modifier was held; resolveModifierRouting decides what it means. */
  modifierHeld?: boolean
  sourceOwner?: HttpLinkSourceOwner
  linkContext?: BrowserLinkOpenContext
  onBrowserOpenComplete?: (result: HttpLinkBrowserCompletion) => void
  /** Settles exactly once with whether routing accepted the open; it says nothing about page load. */
  onAdmission?: (outcome: HttpLinkAdmission) => void | Promise<void>
}

/** Captured when a chooser opens; its actions use these values instead of recapturing. */
export type LinkActionContext = {
  /** Null when the source tab is unknown; never recaptured at action time. */
  linkIntent: LinkOpenIntent | null
  groupIntent: LinkOpenIntent | null
  /** The click's qualified host; null makes Orca destinations refuse before dispatch. */
  clickHostId: ExecutionHostId | null
}

export type HttpLinkBrowserCompletion = { pageId: string | null; background: boolean }

type WorkspaceHttpLinkBrowserRequest = HttpLinkBrowserRequestFields & {
  workspaceId: string
  url: string
  intent: { kind: 'url' }
  linkContext?: BrowserLinkOpenContext
  expectedRuntimeEnvironmentId?: string
  expectedSshConnectionId?: string
  allowClientBrowserFallback?: boolean
  allowSshDeviceBrowser?: boolean
}

/** Resolves to the page id when the page renders on this desktop, else null. */
export type WorkspaceHttpLinkBrowserOpener = (
  request: WorkspaceHttpLinkBrowserRequest
) => Promise<string | null | void>

// Keep original terminal catalog keys: their shipped translations are now shared with native chat.

export type HttpLinkDestination = 'orca' | 'system'

export type HttpLinkActionDestinations = {
  primary: HttpLinkDestination
  alternate?: HttpLinkDestination
  /** Plain and Cmd/Ctrl-click order when it differs from the setting's (a localhost link Orca can reach). */
  plainClick?: { primary: 'orca'; alternate: 'system' }
  /** The Shift switch is on, so Shift+Cmd/Ctrl opens the alternate; otherwise it opens the system browser. */
  shiftOpensAlternate?: true
}

export type HttpLinkActionChoice = { remember: boolean }

export type HttpLinkAction = {
  external?: boolean
  label: string
  /** Destination rows only: the browser a ticked "Always open links this way" saves. */
  rememberAs?: HttpLinkDestination
  /** An alternate row that Shift+Cmd/Ctrl does not open, so it shows no shortcut. */
  noShiftShortcut?: true
  run: (choice?: HttpLinkActionChoice) => void | Promise<void>
}

export function canSourceOwnerOpenInOrca(
  sourceOwner: HttpLinkSourceOwner,
  canOpenOwnedBrowser: boolean
): boolean {
  return (
    sourceOwner.kind === 'local' ||
    ((sourceOwner.kind === 'runtime' || sourceOwner.kind === 'ssh') && canOpenOwnedBrowser)
  )
}

/** Which destinations a clicked link offers, primary first; a remote source that
 *  cannot reach Orca's managed browser offers only the system browser. */
export function httpLinkActionDestinationsFor(
  settings:
    | { openLinksInApp?: boolean; openLinksInAppModifierInverts?: boolean }
    | null
    | undefined,
  sourceOwner: HttpLinkSourceOwner,
  canOpenOwnedBrowser: boolean,
  url?: string,
  worktreeId?: string | null,
  /** False when `local` is only a fallback (a restored pane with no live process): no localhost shortcut. */
  localOwnerConfirmed = true
): HttpLinkActionDestinations {
  if (!canSourceOwnerOpenInOrca(sourceOwner, canOpenOwnedBrowser)) {
    return { primary: 'system' }
  }
  const destinations: HttpLinkActionDestinations = {
    ...(settings?.openLinksInApp === true || isRemoteLoopbackHttpLink(url, sourceOwner, worktreeId)
      ? { primary: 'orca', alternate: 'system' }
      : { primary: 'system', alternate: 'orca' }),
    ...(settings?.openLinksInAppModifierInverts === true ? { shiftOpensAlternate: true } : {})
  }
  return localOwnerConfirmed && isDesktopLocalhostLink(url, sourceOwner)
    ? { ...destinations, plainClick: { primary: 'orca', alternate: 'system' } }
    : destinations
}

export function httpLinkDirectClickDestination(
  destinations: HttpLinkActionDestinations,
  shiftKey: boolean
): HttpLinkDestination {
  if (!shiftKey) {
    return destinations.primary
  }
  // Same Shift rule as Open mode (resolveModifierRouting): the system browser unless the switch inverts.
  return destinations.shiftOpensAlternate
    ? (destinations.alternate ?? destinations.primary)
    : 'system'
}

export function httpLinkDestinationLabel(
  destination: HttpLinkDestination,
  t: Translate = translate
): string {
  return destination === 'orca'
    ? t('auto.components.terminal.pane.TerminalLinkActionPopover.orcaBrowser', 'Orca Browser')
    : t('auto.components.terminal.pane.TerminalLinkActionPopover.systemBrowser', 'System Browser')
}

export function buildHttpLinkActions(
  destinations: HttpLinkActionDestinations | undefined,
  open: (
    destination: HttpLinkDestination | undefined,
    choice?: HttpLinkActionChoice
  ) => void | Promise<void>,
  source?: {
    worktreeId: string
    url?: string
    sourceOwner?: HttpLinkSourceOwner
    sourceTabId?: string | null
    openInSourceGroup: () => void | Promise<void>
  },
  t: Translate = translate
): { primary: HttpLinkAction; alternate?: HttpLinkAction; secondaryActions?: HttpLinkAction[] } {
  const primaryDestination = destinations?.primary
  const primary: HttpLinkAction = {
    external: primaryDestination === 'system',
    label: primaryDestination
      ? httpLinkDestinationLabel(primaryDestination, t)
      : t('auto.components.terminal.pane.TerminalLinkActionPopover.openLink', 'Open link'),
    ...(primaryDestination ? { rememberAs: primaryDestination } : {}),
    run: (choice) => open(primaryDestination, choice)
  }
  const secondaryActions =
    source &&
    (destinations?.primary === 'orca' || destinations?.alternate === 'orca') &&
    canHttpLinkOpenInSourceGroup(
      source.worktreeId,
      source.sourceTabId,
      source.url,
      source.sourceOwner
    )
      ? [
          {
            label: t(
              'auto.components.terminal.pane.TerminalLinkActionPopover.openInNewTab',
              'Open in new tab'
            ),
            run: source.openInSourceGroup
          }
        ]
      : undefined
  const alternateDestination = destinations?.alternate
  if (!alternateDestination) {
    return { primary, ...(secondaryActions ? { secondaryActions } : {}) }
  }
  return {
    primary,
    ...(secondaryActions ? { secondaryActions } : {}),
    alternate: {
      external: alternateDestination === 'system',
      label: httpLinkDestinationLabel(alternateDestination, t),
      rememberAs: alternateDestination,
      ...(destinations &&
      httpLinkDirectClickDestination(destinations, true) !== alternateDestination
        ? { noShiftShortcut: true }
        : {}),
      run: (choice) => open(alternateDestination, choice)
    }
  }
}

export type RoutedHttpLinkOptions = {
  onBrowserOpenComplete?: (result: HttpLinkBrowserCompletion) => void
  worktreeId: string
  sourceTabId?: string | null
  openInSourceGroup?: boolean
  sourceOwner?: HttpLinkSourceOwner
  modifierHeld?: boolean
  forceDestination?: HttpLinkDestination
  /** Present for chooser actions: the click-time capture wins over anything read now. */
  actionContext?: LinkActionContext
  isSourceCurrent?: () => boolean
  onAdmission?: OpenHttpLinkOptions['onAdmission']
}

export function openRoutedHttpLink(url: string, routed: RoutedHttpLinkOptions): void {
  const deps: RoutedHttpLinkOptions = routed.onAdmission
    ? { ...routed, onAdmission: onceAdmission(routed.onAdmission) }
    : routed
  const isLatestRequest = beginLinkOpenRequest()
  const isCurrentRequest = (): boolean => isLatestRequest() && deps.isSourceCurrent?.() !== false
  const action = deps.actionContext
  // A chooser action keeps its click-time capture, a captured null included.
  const linkIntent = action
    ? deps.openInSourceGroup
      ? action.groupIntent
      : action.linkIntent
    : captureHttpLinkIntent(deps.worktreeId, deps.sourceTabId, deps.openInSourceGroup)
  if (deps.openInSourceGroup && !linkIntent) {
    showLinkOpenInGroupRefusedToast()
    void deps.onAdmission?.('refused')
    return
  }
  const linkContext: BrowserLinkOpenContext | undefined = action
    ? { linkIntent, isCurrentRequest, clickHostId: action.clickHostId, requireClickHost: true }
    : deps.sourceTabId
      ? { linkIntent, isCurrentRequest }
      : undefined
  // Why: the clicked link's owner beats the global active runtime for both local and remote routes.
  const sourceOwner = deps.sourceOwner ?? { kind: 'local' }
  if (deps.forceDestination) {
    openHttpLink(url, {
      ...(linkContext ? { linkContext } : {}),
      allowRemoteInApp: true,
      worktreeId: deps.worktreeId,
      forceInApp: deps.forceDestination === 'orca',
      forceSystemBrowser: deps.forceDestination === 'system',
      sourceOwner,
      ...(deps.onBrowserOpenComplete ? { onBrowserOpenComplete: deps.onBrowserOpenComplete } : {}),
      ...(deps.onAdmission ? { onAdmission: deps.onAdmission } : {})
    })
    return
  }
  // A local localhost link prefers Orca without a prompt; Shift still resolves against that preference.
  const preferInApp = isDesktopLocalhostLink(url, sourceOwner)
  if (deps.modifierHeld) {
    // Explicit modifier routing skips the one-time preference prompt; openHttpLink resolves its destination.
    openHttpLink(url, {
      ...(linkContext ? { linkContext } : {}),
      allowRemoteInApp: true,
      worktreeId: deps.worktreeId,
      modifierHeld: true,
      ...(preferInApp ? { preferInApp: true } : {}),
      sourceOwner,
      ...(deps.onBrowserOpenComplete ? { onBrowserOpenComplete: deps.onBrowserOpenComplete } : {}),
      ...(deps.onAdmission ? { onAdmission: deps.onAdmission } : {})
    })
    return
  }

  openHttpLink(url, {
    ...(linkContext ? { linkContext } : {}),
    allowRemoteInApp: true,
    worktreeId: deps.worktreeId,
    ...(preferInApp ? { preferInApp: true } : {}),
    sourceOwner,
    ...(deps.onBrowserOpenComplete ? { onBrowserOpenComplete: deps.onBrowserOpenComplete } : {}),
    ...(deps.onAdmission ? { onAdmission: deps.onAdmission } : {})
  })
}
