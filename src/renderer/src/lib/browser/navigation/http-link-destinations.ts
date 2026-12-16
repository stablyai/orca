import { showLinkOpenInGroupRefusedToast } from '@/components/terminal-pane/links/files/terminal-file-open-in-group-toast'
import { beginLinkOpenRequest } from '../../links/link-open-request'
import { translate } from '@/i18n/i18n'
import {
  openHttpLink,
  captureHttpLinkIntent,
  canHttpLinkOpenInSourceGroup
} from '@/lib/browser/navigation/http-link-routing'
import { isRemoteLoopbackHttpLink } from '@/lib/browser/navigation/http-link-localhost-route'
import type { HttpLinkSourceOwner } from '@/lib/browser/navigation/http-link-routing'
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
  /** The Shift escape-hatch modifier was held; resolveModifierRouting decides what it means. */
  modifierHeld?: boolean
  /** The caller asked for a browser (an "Open in Jira" action or a destination the person picked), so a Jira issue address is not opened in Tasks. */
  explicitBrowser?: boolean
  sourceOwner?: HttpLinkSourceOwner
  /** The host that showed the link, when `sourceOwner` is only the browser that opens it. A Jira
   *  issue address is read with this host's Jira connection instead. */
  jiraSourceOwner?: HttpLinkSourceOwner
  linkContext?: BrowserLinkOpenContext
  onBrowserOpenComplete?: (result: HttpLinkBrowserCompletion) => void
  /** Runs right after a Jira issue address opened in Tasks, so the surface the click came from can close as it does when a browser page opens. Not for a click a newer request replaced, a failed read, or a window other than the main one. */
  onOpenedInTasks?: () => void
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
}

export type HttpLinkAction = {
  external?: boolean
  label: string
  /** Runs the action as a choice the person made from the action list. */
  run: () => void | Promise<void>
  /** Runs the action when a click opens the primary destination without the list (the click behavior
   *  is "open"). Nobody picked a browser then, so the link still follows the routing setting, and a
   *  connected Jira issue goes to Tasks. Absent means `run` already behaves that way. */
  runUnprompted?: () => void | Promise<void>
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
  settings: { openLinksInApp?: boolean } | null | undefined,
  sourceOwner: HttpLinkSourceOwner,
  canOpenOwnedBrowser: boolean,
  url?: string,
  worktreeId?: string | null
): HttpLinkActionDestinations {
  if (!canSourceOwnerOpenInOrca(sourceOwner, canOpenOwnedBrowser)) {
    return { primary: 'system' }
  }
  return settings?.openLinksInApp === true || isRemoteLoopbackHttpLink(url, sourceOwner, worktreeId)
    ? { primary: 'orca', alternate: 'system' }
    : { primary: 'system', alternate: 'orca' }
}

export function httpLinkDirectClickDestination(
  destinations: HttpLinkActionDestinations,
  shiftKey: boolean
): HttpLinkDestination {
  return shiftKey ? (destinations.alternate ?? destinations.primary) : destinations.primary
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
  /** `explicitBrowser` is true for a destination picked from the list and false for the unprompted
   *  primary open, so the opener can tell a person's browser choice from the setting's default. */
  open: (
    destination: HttpLinkDestination | undefined,
    explicitBrowser?: boolean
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
    run: () => open(primaryDestination),
    runUnprompted: () => open(primaryDestination, false)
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
      run: () => open(alternateDestination)
    }
  }
}

export type HttpLinkRoutingPreferenceRequester = (
  url: string
) => boolean | Promise<boolean> | null | undefined

export type RoutedHttpLinkOptions = {
  onBrowserOpenComplete?: (result: HttpLinkBrowserCompletion) => void
  onOpenedInTasks?: () => void
  worktreeId: string
  sourceTabId?: string | null
  openInSourceGroup?: boolean
  sourceOwner?: HttpLinkSourceOwner
  modifierHeld?: boolean
  forceDestination?: HttpLinkDestination
  /** forceDestination is also the setting's default, so only a destination the person picked sets this. */
  explicitBrowser?: boolean
  requestOpenLinksInAppPreference?: HttpLinkRoutingPreferenceRequester
}

export function openRoutedHttpLink(url: string, deps: RoutedHttpLinkOptions): void {
  const isCurrentRequest = beginLinkOpenRequest()
  const linkIntent = captureHttpLinkIntent(
    deps.worktreeId,
    deps.sourceTabId,
    deps.openInSourceGroup
  )
  if (deps.openInSourceGroup && !linkIntent) {
    showLinkOpenInGroupRefusedToast()
    return
  }
  const linkContext = deps.sourceTabId ? { linkIntent, isCurrentRequest } : undefined
  // Why: the clicked link's owner beats the global active runtime for both local and remote routes.
  const sourceOwner = deps.sourceOwner ?? { kind: 'local' }
  const completion = {
    ...(deps.onBrowserOpenComplete ? { onBrowserOpenComplete: deps.onBrowserOpenComplete } : {}),
    ...(deps.onOpenedInTasks ? { onOpenedInTasks: deps.onOpenedInTasks } : {})
  }
  if (deps.forceDestination) {
    openHttpLink(url, {
      ...(linkContext ? { linkContext } : {}),
      allowRemoteInApp: true,
      worktreeId: deps.worktreeId,
      ...(deps.explicitBrowser ? { explicitBrowser: true } : {}),
      forceInApp: deps.forceDestination === 'orca',
      forceSystemBrowser: deps.forceDestination === 'system',
      sourceOwner,
      ...completion
    })
    return
  }
  if (deps.modifierHeld) {
    // Explicit modifier routing skips the one-time preference prompt; openHttpLink resolves its destination.
    openHttpLink(url, {
      ...(linkContext ? { linkContext } : {}),
      allowRemoteInApp: true,
      worktreeId: deps.worktreeId,
      modifierHeld: true,
      sourceOwner,
      ...completion
    })
    return
  }

  // Why: remote sources use the persisted routing preference and never prompt the viewing client.
  const preferenceDecision =
    sourceOwner.kind === 'local' ? deps.requestOpenLinksInAppPreference?.(url) : null
  if (preferenceDecision === null || preferenceDecision === undefined) {
    openHttpLink(url, {
      ...(linkContext ? { linkContext } : {}),
      allowRemoteInApp: true,
      worktreeId: deps.worktreeId,
      sourceOwner,
      ...completion
    })
    return
  }

  // Prevent native navigation before awaiting the initial routing-preference dialog.
  void Promise.resolve(preferenceDecision)
    .then((openInOrca) => {
      openHttpLink(url, {
        ...(linkContext ? { linkContext } : {}),
        allowRemoteInApp: true,
        worktreeId: deps.worktreeId,
        forceSystemBrowser: !openInOrca,
        sourceOwner,
        ...completion
      })
    })
    .catch(() => {
      openHttpLink(url, {
        ...(linkContext ? { linkContext } : {}),
        allowRemoteInApp: true,
        worktreeId: deps.worktreeId,
        forceSystemBrowser: true,
        sourceOwner,
        ...completion
      })
    })
}
