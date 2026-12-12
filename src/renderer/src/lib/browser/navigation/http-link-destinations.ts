import { showLinkOpenInGroupRefusedToast } from '@/components/terminal-pane/links/files/terminal-file-open-in-group-toast'
import { beginLinkOpenRequest } from '../../links/link-open-request'
import { translate } from '@/i18n/i18n'
import { toast } from 'sonner'
import {
  openHttpLink,
  captureHttpLinkIntent,
  canHttpLinkOpenInSourceGroup,
  configuredExtraLinkBrowser
} from '@/lib/browser/navigation/http-link-routing'
import type { InstalledBrowser } from '../../../../../shared/browser/installed-browsers/installed-browser'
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
  /** Launches a system-browser destination in place of the OS default browser. */
  systemBrowserOpener?: (url: string) => Promise<void>
  /** Unconditional for local sources: open inside Orca regardless of settings. */
  forceInApp?: boolean
  /** The Shift escape-hatch modifier was held; resolveModifierRouting decides what it means. */
  modifierHeld?: boolean
  sourceOwner?: HttpLinkSourceOwner
  linkContext?: BrowserLinkOpenContext
  onBrowserOpenComplete?: (result: HttpLinkBrowserCompletion) => void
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

/** A destination a link action can open; the installed browser is never a routing default. */
export type HttpLinkOpenDestination = HttpLinkDestination | 'installed-browser'

export type HttpLinkActionDestinations = {
  primary: HttpLinkDestination
  alternate?: HttpLinkDestination
}

export type HttpLinkAction = {
  external?: boolean
  label: string
  run: () => void | Promise<void>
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

function installedBrowserAction(
  destinations: HttpLinkActionDestinations | undefined,
  open: (destination: HttpLinkOpenDestination | undefined) => void | Promise<void>,
  url: string | undefined
): HttpLinkAction | null {
  const offersSystemBrowser =
    destinations?.primary === 'system' || destinations?.alternate === 'system'
  const browser =
    offersSystemBrowser && url && /^https?:/i.test(url) ? configuredExtraLinkBrowser() : null
  return browser
    ? { external: true, label: browser.name, run: () => open('installed-browser') }
    : null
}

export function buildHttpLinkActions(
  destinations: HttpLinkActionDestinations | undefined,
  open: (destination: HttpLinkOpenDestination | undefined) => void | Promise<void>,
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
    run: () => open(primaryDestination)
  }
  const openInNewTab =
    source &&
    (destinations?.primary === 'orca' || destinations?.alternate === 'orca') &&
    canHttpLinkOpenInSourceGroup(
      source.worktreeId,
      source.sourceTabId,
      source.url,
      source.sourceOwner
    )
      ? {
          label: t(
            'auto.components.terminal.pane.TerminalLinkActionPopover.openInNewTab',
            'Open in new tab'
          ),
          run: source.openInSourceGroup
        }
      : null
  const secondaryRows = [installedBrowserAction(destinations, open, source?.url), openInNewTab]
  const secondaryActions = secondaryRows.some((row) => row !== null)
    ? secondaryRows.filter((row): row is HttpLinkAction => row !== null)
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
  worktreeId: string
  sourceTabId?: string | null
  openInSourceGroup?: boolean
  sourceOwner?: HttpLinkSourceOwner
  modifierHeld?: boolean
  forceDestination?: HttpLinkOpenDestination
  requestOpenLinksInAppPreference?: HttpLinkRoutingPreferenceRequester
}

async function openUrlInInstalledBrowser(browser: InstalledBrowser, url: string): Promise<void> {
  const result = await window.api.shell
    .openUrlInInstalledBrowser?.(browser.id, url)
    .catch(() => null)
  if (!result?.ok) {
    toast.error(
      translate(
        'auto.lib.browser.navigation.httpLinkDestinations.installedBrowserOpenFailed',
        "Couldn't open the link in {{value0}}",
        { value0: browser.name }
      )
    )
  }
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
  if (deps.forceDestination) {
    const installedBrowser =
      deps.forceDestination === 'installed-browser' ? configuredExtraLinkBrowser() : null
    if (deps.forceDestination === 'installed-browser' && !installedBrowser) {
      return
    }
    openHttpLink(url, {
      ...(linkContext ? { linkContext } : {}),
      allowRemoteInApp: true,
      worktreeId: deps.worktreeId,
      forceInApp: deps.forceDestination === 'orca',
      forceSystemBrowser: deps.forceDestination !== 'orca',
      ...(installedBrowser
        ? {
            systemBrowserOpener: (target: string) =>
              openUrlInInstalledBrowser(installedBrowser, target)
          }
        : {}),
      sourceOwner,
      ...(deps.onBrowserOpenComplete ? { onBrowserOpenComplete: deps.onBrowserOpenComplete } : {})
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
      ...(deps.onBrowserOpenComplete ? { onBrowserOpenComplete: deps.onBrowserOpenComplete } : {})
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
      ...(deps.onBrowserOpenComplete ? { onBrowserOpenComplete: deps.onBrowserOpenComplete } : {})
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
        ...(deps.onBrowserOpenComplete ? { onBrowserOpenComplete: deps.onBrowserOpenComplete } : {})
      })
    })
    .catch(() => {
      openHttpLink(url, {
        ...(linkContext ? { linkContext } : {}),
        allowRemoteInApp: true,
        worktreeId: deps.worktreeId,
        forceSystemBrowser: true,
        sourceOwner,
        ...(deps.onBrowserOpenComplete ? { onBrowserOpenComplete: deps.onBrowserOpenComplete } : {})
      })
    })
}
