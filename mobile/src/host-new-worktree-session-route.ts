import {
  BRIDGE_MAX_ROUTE_HREF_CHARS,
  BRIDGE_MAX_ROUTE_PARAM_CHARS
} from './mobile-web-shell/bridge/protocol/bridge-caps'
import type { StartedThread } from './new-workspace/launcher/start-launcher-thread'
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

type SessionPath = `/h/${string}/session/${string}`

// The shell limits each decoded parameter separately from the encoded href.
function sessionText(value: string): string {
  if (value.length <= BRIDGE_MAX_ROUTE_PARAM_CHARS) {
    return value
  }
  let prefix = ''
  for (const point of value) {
    if (prefix.length + point.length >= BRIDGE_MAX_ROUTE_PARAM_CHARS) {
      break
    }
    prefix += point
  }
  return `${prefix}…`
}

// Keep the workspace and pane routable even when a host returns a long diagnostic.
function sessionRoute(path: SessionPath, params: URLSearchParams): `${SessionPath}?${string}` {
  const limit = BRIDGE_MAX_ROUTE_HREF_CHARS - ROUTE_HREF_SLACK
  const paneKey = params.get('paneKey')
  const target = new URLSearchParams()
  const peer = params.get('expectedPeerFingerprint')
  if (peer) {
    target.set('expectedPeerFingerprint', peer)
  }
  if (paneKey) {
    target.set('paneKey', paneKey)
  }
  // A shortened pane ID could target the wrong tab. The workspace still opens without it.
  if (
    paneKey &&
    (paneKey.length > BRIDGE_MAX_ROUTE_PARAM_CHARS || `${path}?${target}`.length > limit)
  ) {
    params.delete('paneKey')
  }
  const fits = () => `${path}?${params}`.length <= limit
  if (fits()) {
    return `${path}?${params}`
  }
  // Bound all three together so a long encoded name can't crowd out a delivery warning.
  const fields = ['name', 'warning', CREATED_HOST_WARNING_PARAM].flatMap((key) => {
    const value = params.get(key)
    return value === null ? [] : [{ key, value, points: Array.from(value) }]
  })
  const shorten = (length: number) => {
    for (const { key, value, points } of fields) {
      if (!length) {
        params.delete(key)
      } else {
        params.set(key, points.length <= length ? value : `${points.slice(0, length).join('')}…`)
      }
    }
  }
  let low = 0
  let high = BRIDGE_MAX_ROUTE_PARAM_CHARS
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    shorten(mid)
    if (fits()) {
      low = mid
    } else {
      high = mid - 1
    }
  }
  shorten(low)
  return `${path}?${params}`
}

/** A thread started in a workspace that was already there; opens on its own tab. */
export function startedThreadSessionRoute(
  hostId: string,
  thread: StartedThread
): `/h/${string}/session/${string}?${string}` {
  const params = new URLSearchParams({ name: sessionText(thread.name) })
  if (thread.expectedPeerFingerprint) {
    params.set('expectedPeerFingerprint', thread.expectedPeerFingerprint)
  }
  if (thread.paneKey) {
    params.set('paneKey', thread.paneKey)
  }
  if (thread.warning) {
    params.set('warning', sessionText(thread.warning))
  }
  return sessionRoute(
    `/h/${encodeURIComponent(hostId)}/session/${encodeURIComponent(thread.worktreeId)}`,
    params
  )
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
  const params = new URLSearchParams({ name: sessionText(worktreeName), created: '1' })
  const hostText = warning?.text?.trim() ?? ''
  const setup = warning?.setupNeedsNewerHost ? createdSetupNeedsNewerHostLine() : ''
  const said = [hostText, setup].filter(Boolean).join(' ')
  if (said) {
    params.set('warning', sessionText(said))
  }
  const path: SessionPath = `/h/${encodeURIComponent(hostId)}/session/${encodeURIComponent(worktreeId)}`
  if (setup) {
    params.set(CREATED_SETUP_UPDATE_PARAM, 'update')
    if (hostText) {
      params.set(CREATED_HOST_WARNING_PARAM, sessionText(hostText))
    }
    // Keep the update notice for older pages even when the host's words won't fit twice.
    if (
      said.length > BRIDGE_MAX_ROUTE_PARAM_CHARS ||
      `${path}?${params}`.length > BRIDGE_MAX_ROUTE_HREF_CHARS - ROUTE_HREF_SLACK
    ) {
      params.set('warning', sessionText(setup))
    }
  }
  return sessionRoute(path, params)
}
