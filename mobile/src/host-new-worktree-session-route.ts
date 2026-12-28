import { BRIDGE_MAX_ROUTE_HREF_CHARS } from './mobile-web-shell/bridge/protocol/bridge-caps'
import { translate } from './i18n/mobile-i18n'

/** What a new workspace's session says about how its creation went. */
export type CreatedWorkspaceWarning = {
  /** The host's create warning (e.g. the startup terminal failed to spawn) and any setup note. */
  text?: string
  /** The approved setup couldn't run on an older host; the session shows the update notice. */
  setupNeedsNewerHost?: true
}

/** The session route's flag for `setupNeedsNewerHost`; with it, `hostWarning` holds the host's own words. */
export const CREATED_SETUP_UPDATE_PARAM = 'setup'
export const CREATED_HOST_WARNING_PARAM = 'hostWarning'

// Room left in the shell's route cap for what is appended later (the execution host).
const ROUTE_HREF_SLACK = 256

/** The sentence a session shows for that setup when it reads only `warning`. */
export function createdSetupNeedsNewerHostLine(): string {
  return translate(
    'newWorkspace.createdSetupReview.hostUnsupported',
    'Approved. Update Orca on the workspace host to run setup for an existing workspace.'
  )
}

/** The host's warning with what running the reviewed setup said; undefined when neither said anything. */
export function createdWorkspaceWarning(
  hostWarning: string | undefined,
  setup?: CreatedWorkspaceWarning
): CreatedWorkspaceWarning | undefined {
  const text = [hostWarning, setup?.text].filter(Boolean).join(' ')
  if (!text && !setup?.setupNeedsNewerHost) {
    return undefined
  }
  return {
    ...(text ? { text } : {}),
    ...(setup?.setupNeedsNewerHost ? { setupNeedsNewerHost: true } : {})
  }
}

/** What the session page shows: the flag with the host's words where it got both, else `warning` as is. */
export function readCreatedWorkspaceWarning(params: {
  warning?: string
  setup?: string
  hostWarning?: string
}): { text: string; setupUpdate: boolean } {
  return params.setup === 'update'
    ? { text: params.hostWarning?.trim() ?? '', setupUpdate: true }
    : { text: params.warning?.trim() ?? '', setupUpdate: false }
}

/** A thread started in a workspace that was already there; opens on its own tab. */
export function startedThreadSessionRoute(
  hostId: string,
  thread: { worktreeId: string; name: string; paneKey?: string; warning?: string }
): `/h/${string}/session/${string}?${string}` {
  const params = new URLSearchParams({ name: thread.name })
  if (thread.paneKey) {
    params.set('paneKey', thread.paneKey)
  }
  if (thread.warning) {
    params.set('warning', thread.warning)
  }
  return `/h/${encodeURIComponent(hostId)}/session/${encodeURIComponent(thread.worktreeId)}?${params}`
}

/**
 * `warning` keeps the sentence joined on, for session pages and shells that predate the flag; `setup`
 * and `hostWarning` let newer ones show the update notice beside the host's own words.
 */
export function hostNewWorktreeSessionRoute(
  hostId: string,
  worktreeId: string,
  worktreeName: string,
  warning?: CreatedWorkspaceWarning
): `/h/${string}/session/${string}?${string}` {
  const params = new URLSearchParams({ name: worktreeName, created: '1' })
  const hostText = warning?.text?.trim() ?? ''
  const said = [hostText, warning?.setupNeedsNewerHost ? createdSetupNeedsNewerHostLine() : '']
    .filter(Boolean)
    .join(' ')
  if (said) {
    params.set('warning', said)
  }
  const path: `/h/${string}/session/${string}` = `/h/${encodeURIComponent(hostId)}/session/${encodeURIComponent(worktreeId)}`
  if (warning?.setupNeedsNewerHost) {
    const flagged = new URLSearchParams(params)
    flagged.set(CREATED_SETUP_UPDATE_PARAM, 'update')
    if (hostText) {
      flagged.set(CREATED_HOST_WARNING_PARAM, hostText)
    }
    // Past the cap the shell refuses the route, so a long warning keeps only the joined sentence.
    if (`${path}?${flagged}`.length <= BRIDGE_MAX_ROUTE_HREF_CHARS - ROUTE_HREF_SLACK) {
      return `${path}?${flagged}`
    }
  }
  return `${path}?${params}`
}
