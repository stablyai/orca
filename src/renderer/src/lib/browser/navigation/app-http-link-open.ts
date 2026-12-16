import { resolveNativeChatHttpLinkSourceOwner } from '@/components/native-chat/links/actions/native-chat-http-link-source-owner'
import { canOpenRemoteLinkInWorkspaceBrowser } from '../workspace/workspace-browser-route-eligibility'
import { getWorkspaceClientCreationActionPolicy } from '../../workspace/creation/surface-policy/client-creation-action-policy'
import { openOwnedHttpLink } from './http-link-routing'
import { beginJiraIssueLinkOpen } from './http-link-jira-routing'
import type { JiraIssueLinkOpen } from './http-link-jira-routing'
import type { HttpLinkDestination, HttpLinkSourceOwner } from './http-link-routing'
import { getShortcutPlatform } from '../../keyboard/shortcut-platform'
import type { AppState } from '@/store/types'

// The store registers itself so link buttons need not import it.
let appStateAccessor: (() => AppState) | null = null

export function registerAppHttpLinkStateAccessor(fn: () => AppState): void {
  appStateAccessor = fn
}

type AppHttpLinkClick = Pick<MouseEvent, 'metaKey' | 'ctrlKey' | 'shiftKey'>

export type OpenAppHttpLinkOptions = {
  /** The workspace the link belongs to; defaults to the active one. */
  worktreeId?: string | null
  /** The click, so the setting's Shift escape modifier applies. */
  event?: AppHttpLinkClick
  /** Opens in the workspace's browser whatever the link setting says. */
  forceInApp?: boolean
  /** Explicit destination override when a surface bypasses the link setting. */
  destination?: 'orca' | 'system'
  /** The link comes from this computer (a plugin), so it stays off remote workspace browsers. */
  localSource?: boolean
  /** An "Open in Jira" action means a browser, so the Jira issue address is not opened in Tasks. */
  explicitBrowser?: boolean
  /** The Jira request the click started before a wait, from `beginAppHttpLinkOpen`. */
  jiraIssueOpen?: JiraIssueLinkOpen
}

function isEscapeModifierClick(event: AppHttpLinkClick | undefined): boolean {
  return Boolean(
    event?.shiftKey && (getShortcutPlatform() === 'darwin' ? event.metaKey : event.ctrlKey)
  )
}

/** Opens a web link from Orca's own UI per the link setting, in the given or active workspace. */
export function openAppHttpLink(
  url: string,
  options: OpenAppHttpLinkOptions = {}
): HttpLinkDestination {
  // Like the system-browser bridge, ignore anything that is not a web link.
  if (!/^https?:\/\//i.test(url)) {
    return 'none'
  }
  const state = appStateAccessor?.()
  const hostWorktreeId = options.worktreeId || state?.activeWorktreeId
  const linkOwner =
    state && hostWorktreeId ? resolveNativeChatHttpLinkSourceOwner(state, hostWorktreeId) : null
  const host =
    state && hostWorktreeId && linkOwner
      ? resolveBrowserHost(state, hostWorktreeId, linkOwner, options.localSource === true)
      : null
  if (options.destination === 'system') {
    return openOwnedHttpLink(url, {
      worktreeId: host?.worktreeId ?? null,
      sourceOwner: host?.owner ?? LOCAL_OWNER,
      forceSystemBrowser: true,
      explicitBrowser: true,
      jiraIssueOpen: options.jiraIssueOpen
    })
  }
  if (options.destination === 'orca') {
    return openOwnedHttpLink(url, {
      worktreeId: host?.worktreeId ?? null,
      sourceOwner: host?.owner ?? LOCAL_OWNER,
      allowRemoteInApp: Boolean(host),
      forceInApp: Boolean(host),
      forceSystemBrowser: !host,
      explicitBrowser: true,
      jiraIssueOpen: options.jiraIssueOpen
    })
  }
  return openOwnedHttpLink(url, {
    worktreeId: host?.worktreeId ?? null,
    sourceOwner: host?.owner ?? LOCAL_OWNER,
    // Why: when the workspace browser cannot host the link, the browser owner falls back to this
    // desktop, but the workspace's host still owns the Jira connection that reads the issue.
    jiraSourceOwner: options.localSource ? LOCAL_OWNER : (linkOwner ?? LOCAL_OWNER),
    allowRemoteInApp: true,
    modifierHeld: isEscapeModifierClick(options.event),
    jiraIssueOpen: options.jiraIssueOpen,
    ...(options.forceInApp ? { forceInApp: true } : {}),
    ...(options.explicitBrowser || options.forceInApp ? { explicitBrowser: true } : {})
  })
}

/** Starts the Jira request `openAppHttpLink(url, { event })` would start, for a click that reaches
 *  it only after a wait, so the click keeps its place among this window's Jira opens. */
export function beginAppHttpLinkOpen(
  url: string,
  event: AppHttpLinkClick
): JiraIssueLinkOpen | null {
  return beginJiraIssueLinkOpen(url, !isEscapeModifierClick(event))
}

const LOCAL_OWNER: HttpLinkSourceOwner = { kind: 'local' }

/** The workspace's browser hosts the link under its own owner; without one, the system browser does. */
function resolveBrowserHost(
  state: AppState,
  worktreeId: string,
  owner: HttpLinkSourceOwner,
  localSource: boolean
): { worktreeId: string; owner: HttpLinkSourceOwner } | null {
  // Why: a remote workspace browser browses from its host, which may not reach this computer's
  // localhost, intranet or VPN hosts.
  if (localSource && owner.kind !== 'local') {
    return null
  }
  const canHost =
    owner.kind === 'local'
      ? getWorkspaceClientCreationActionPolicy(state, worktreeId)['managed-browser'].state ===
        'enabled'
      : canOpenRemoteLinkInWorkspaceBrowser(state, worktreeId, owner)
  return canHost ? { worktreeId, owner } : null
}

type AppHttpLinkAnchorClick = AppHttpLinkClick &
  Pick<MouseEvent, 'button' | 'altKey' | 'preventDefault'> & { currentTarget: HTMLAnchorElement }

/** Routes plain and escape-modifier anchor clicks; other modifier clicks keep the browser default. */
export function openAppHttpLinkFromAnchor(
  event: AppHttpLinkAnchorClick,
  worktreeId?: string | null
): void {
  const anchor = event.currentTarget
  const plainClick = !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
  if (
    event.button !== 0 ||
    !/^https?:$/.test(anchor.protocol) ||
    !(plainClick || isEscapeModifierClick(event))
  ) {
    return
  }
  event.preventDefault()
  openAppHttpLink(anchor.href, { worktreeId, event })
}

type AppHttpLinkAnchorAuxClick = Pick<MouseEvent, 'defaultPrevented'> &
  Pick<AppHttpLinkAnchorClick, 'button' | 'preventDefault' | 'currentTarget'>

/** A middle click opens an anchor in the system browser natively. A Jira issue address opens there
 *  through Orca instead, so it takes its place among this window's Jira opens. Other addresses and a
 *  click a handler already took keep the native open. */
export function openJiraIssueLinkFromAnchorMiddleClick(event: AppHttpLinkAnchorAuxClick): void {
  if (event.button !== 1 || event.defaultPrevented) {
    return
  }
  const url = event.currentTarget.href
  const jiraIssueOpen = beginJiraIssueLinkOpen(url, false)
  if (jiraIssueOpen) {
    event.preventDefault()
    openAppHttpLink(url, { destination: 'system', jiraIssueOpen })
  }
}
