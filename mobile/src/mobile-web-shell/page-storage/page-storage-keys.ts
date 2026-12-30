import { LAUNCH_PICTURE_TARGETS_KEY } from '../bridge/app-page/launch-picture-targets-key'
/**
 * Which of the app's stored keys the page may read and write, and how much of each.
 *
 * AsyncStorage's web build is `window.localStorage`, which the page does not have: Android turns
 * DOM storage off and on iOS the origin host is the session id, so anything written there is empty
 * again on the next remount. A pin that silently forgets itself is worse than one that cannot be
 * set, so the page's store is the app's, reached over the `storage` grant.
 *
 * An allowlist and not a passthrough. Everything the app keeps under `orca:` is in one namespace —
 * paired hosts, push registrations — and a page that could write any of them could rewrite state
 * the native app owns. A prefix is listed only where the key carries an id the desktop chooses; the
 * rest are exact.
 *
 * Every key here was read off a page route's own closure rather than taken from a list: a key a
 * screen reads and this file does not name is a preference that silently falls back to its default
 * inside the page and keeps working outside it, which is the failure the grant exists to end
 */
const CLOSED_BOT_GROUP_THREADS_PREFIX = 'orca:closedBotGroupThreads:'
export const CHAT_ANNOTATIONS_STORAGE_PREFIX = 'orca:chatAnnotations:v1:'
export const CHAT_RECOVERY_PREFIXES = {
  drafts: 'orca:chatDraftRecovery:v1:',
  annotations: 'orca:chatNoteRecovery:v1:'
} as const

export const TERMINAL_SHORTCUT_STORAGE_KEYS = [
  'orca:terminal-accessory-layout',
  'orca:custom-accessory-keys'
] as const

export const TERMINAL_SETTINGS_STORAGE_KEYS = [
  ...TERMINAL_SHORTCUT_STORAGE_KEYS,
  'orca:defaultSessionView',
  'orca:newAgentSurface',
  'orca:terminalTextScale',
  'orca:terminalFontStyle',
  'orca:terminalAutocompleteEnabled',
  'orca:terminalLinkOpenMode',
  /** Chat text size, font and spacing, so an open chat follows Settings too. */
  'orca:nativeChatText',
  /** Used or remaining on usage bars, so an open Accounts page follows Settings. */
  'orca:usagePercentageDisplay',
  'orca:fileExplorerCompactFolders',
  /** Dictation and chat sends from other pages, so an open terminal's History shows them. */
  'orca:terminal-input-history',
  /** Predictive local echo mode and style, so an open terminal follows Settings. */
  'orca:terminalPredictiveEchoMode',
  'orca:terminalPredictiveEchoStyle',
  /** Per-page browser view mode choices from other pages, so mounted pages merge current choices. */
  'orca:browserViewModes',
  /** Groups left on Everywhere from other pages, so an open page adds to the current list. */
  'orca:botGroupItemsEverywhere'
] as const

export const PAGE_STORAGE_EXACT_KEYS = [
  'orca:last-visited-worktree',
  'orca:hostSidebarWidth',
  'orca:hostDockWidth',
  'orca:terminal-accessory-layout',
  'orca:custom-accessory-keys',
  'orca:defaultSessionView',
  /** Legacy journal access for embedded pages served by older hosts. */
  'orca:mobileStructuredSendOperations:v1',
  'orca:terminalTextScale',
  'orca:terminalAutocompleteEnabled',
  /** Whether a terminal link opens in Orca's browser or the phone's. */
  'orca:terminalLinkOpenMode',
  /** The split terminal's chosen direction. */
  'orca:terminalSplitLayout',
  /** Terminal font, line spacing and weight. */
  'orca:terminalFontStyle',
  /** Chat text size, font and spacing; a pinch in a chat saves here. */
  'orca:nativeChatText',
  /** The New Tab sheet's Chat or CLI pick. */
  'orca:newAgentSurface',
  /** Whether usage bars show the percentage used or remaining. */
  'orca:usagePercentageDisplay',
  'orca:fileExplorerCompactFolders',
  /** Dictation and sent chat messages, for the terminal toolbar's History. */
  'orca:terminal-input-history',
  /** Where the terminal toolbar's D-pad floats, and whether it's locked there. */
  'orca:terminal-direction-pad',
  /** Predictive local echo mode and predicted text style. */
  'orca:terminalPredictiveEchoMode',
  'orca:terminalPredictiveEchoStyle',
  /** Explicit per-page Desktop site / Mobile view choices in the browser pane. */
  'orca:browserViewModes',
  /** Recently `@`-mentioned bots on this device, shared by chat and item comment boxes. */
  'orca:nativeChat:recentMentions',
  /** Task sources turned off in the Tasks filter. */
  'orca:hiddenTaskSources',
  /** Bot groups whose Items list was left on Everywhere. */
  'orca:botGroupItemsEverywhere'
] as const

/** What the app's own pages (Home) keep. Only a page opened on an app route is sent or may write these. */
const APP_PAGE_STORAGE_KEYS = [
  LAUNCH_PICTURE_TARGETS_KEY,
  'orca:homeTabOrder:v1',
  'orca:homeBotPins:v1',
  'orca:feedPreviewLayout:v1',
  'orca:homeTabHost:usage',
  'orca:homeTabHost:automations',
  'orca:homeWorkspaceView',
  'orca:agentListView',
  'orca:activityItemClears:v1',
  'orca.bots.chatFolds',
  ...TERMINAL_SETTINGS_STORAGE_KEYS
] as const

const APP_PAGE_PATHNAMES: ReadonlySet<string> = new Set([
  '/',
  '/settings',
  '/appearance-settings',
  '/browser-settings',
  '/native-chat-settings',
  '/terminal-settings',
  '/host-settings',
  '/terminal-font-settings',
  '/terminal-keys',
  '/notifications',
  '/voice-settings',
  '/about'
])

/** The app screens a page draws; they name no computer. */
export function isAppPagePathname(pathname: string): boolean {
  return APP_PAGE_PATHNAMES.has(pathname)
}

/**
 * Keys added after pages stopped sharing one allowlist with every host. An older page's `init`
 * reader refines each key against its own list and refuses the whole frame on one it lacks, so
 * the host sends these only to a page whose `ready` named them in `storageKeys`.
 */
export const NEGOTIATED_PAGE_STORAGE_KEYS = [
  'orca:terminalSplitLayout',
  'orca:terminalFontStyle',
  'orca:nativeChatText',
  'orca:newAgentSurface',
  'orca:usagePercentageDisplay',
  'orca:fileExplorerCompactFolders',
  'orca:terminal-input-history',
  'orca:terminal-direction-pad',
  'orca:terminalPredictiveEchoMode',
  'orca:terminalPredictiveEchoStyle',
  'orca:browserViewModes',
  'orca:nativeChat:recentMentions',
  'orca:hiddenTaskSources',
  'orca:botGroupItemsEverywhere',
  CLOSED_BOT_GROUP_THREADS_PREFIX,
  CHAT_ANNOTATIONS_STORAGE_PREFIX,
  ...Object.values(CHAT_RECOVERY_PREFIXES)
] as const

const NEGOTIATED_PAGE_STORAGE_KEY_PREFIXES = [
  CLOSED_BOT_GROUP_THREADS_PREFIX,
  CHAT_ANNOTATIONS_STORAGE_PREFIX,
  ...Object.values(CHAT_RECOVERY_PREFIXES)
] as const

/** Whether a page that declared `storageKeys` (null: declared nothing) reads this key in `init`. */
export function pageReadsStorageKey(key: string, declared: readonly string[] | null): boolean {
  const negotiationKey =
    NEGOTIATED_PAGE_STORAGE_KEY_PREFIXES.find((prefix) => key.startsWith(prefix)) ?? key
  return (
    !NEGOTIATED_PAGE_STORAGE_KEYS.some((negotiated) => negotiated === negotiationKey) ||
    (declared?.includes(negotiationKey) ?? false)
  )
}

/** The part of `init` storage the page on the other side can read. */
export function pageStorageForReader(
  held: PageStorageForInit,
  declared: readonly string[] | null
): PageStorageForInit {
  return {
    storage: Object.fromEntries(
      Object.entries(held.storage).filter(([key]) => pageReadsStorageKey(key, declared))
    ),
    storageOversize: held.storageOversize.filter((key) => pageReadsStorageKey(key, declared))
  }
}

export const PAGE_STORAGE_KEY_PREFIXES = [
  'orca:pins:',
  'orca:nativeChatTabs:',
  'orca:terminalLiveInputDisabled:',
  'orca:terminalDrafts:',
  CHAT_ANNOTATIONS_STORAGE_PREFIX,
  ...Object.values(CHAT_RECOVERY_PREFIXES),
  CLOSED_BOT_GROUP_THREADS_PREFIX
] as const

export const PAGE_STORAGE_MAX_VALUE_CHARS = 16 * 1024
export const PAGE_STORAGE_MAX_KEY_CHARS = 256
export const PAGE_STORAGE_MAX_ENTRIES = 32

export function isPageStorageKey(key: string): boolean {
  if (key.length > PAGE_STORAGE_MAX_KEY_CHARS) {
    return false
  }
  return (
    PAGE_STORAGE_EXACT_KEYS.some((allowed) => allowed === key) ||
    APP_PAGE_STORAGE_KEYS.some((allowed) => allowed === key) ||
    PAGE_STORAGE_KEY_PREFIXES.some((prefix) => key.startsWith(prefix) && key.length > prefix.length)
  )
}

// Derive workspace scope from the pathname both endpoints receive; only session routes currently own workspace keys.
export function pageRouteWorkspace(
  pathname: string
): { hostId: string; worktreeId: string } | null {
  const scope = pageRouteScope(pathname, 'session')
  return scope ? { hostId: scope.hostId, worktreeId: scope.id } : null
}

function pageRouteScope(
  pathname: string,
  route: 'session' | 'group'
): { hostId: string; id: string } | null {
  const segments = pathname.split('/')
  if (segments.length !== 5 || segments[0] !== '' || segments[1] !== 'h') {
    return null
  }
  if (segments[3] !== route) {
    return null
  }
  try {
    const hostId = decodeURIComponent(segments[2] ?? '')
    const id = decodeURIComponent(segments[4] ?? '')
    return hostId === '' || id === '' ? null : { hostId, id }
  } catch {
    // Malformed escapes must yield no workspace key, never a key constructed from invalid route text.
    return null
  }
}

const WORKSPACE_KEY_PREFIXES = [
  'orca:nativeChatTabs:',
  'orca:terminalLiveInputDisabled:',
  'orca:terminalDrafts:',
  CHAT_ANNOTATIONS_STORAGE_PREFIX,
  ...Object.values(CHAT_RECOVERY_PREFIXES)
] as const

const HOST_SCOPED_KEY_PREFIXES = [
  ...WORKSPACE_KEY_PREFIXES,
  CLOSED_BOT_GROUP_THREADS_PREFIX
] as const

export function workspaceScopedKey(prefix: string, hostId: string, worktreeId: string): string {
  return `${prefix}${encodeURIComponent(hostId)}:${encodeURIComponent(worktreeId)}`
}

export function closedBotGroupThreadsStorageKey(hostId: string, groupId: string): string {
  return workspaceScopedKey(CLOSED_BOT_GROUP_THREADS_PREFIX, hostId, groupId)
}

// Host-area pages may access any workspace or group here; encoded host ids contain no colon, preventing cross-host prefix matches.
export function isHostWorkspaceStorageKey(key: string, hostId: string): boolean {
  const scope = `${encodeURIComponent(hostId)}:`
  return HOST_SCOPED_KEY_PREFIXES.some(
    (prefix) => key.startsWith(prefix + scope) && key.length > prefix.length + scope.length
  )
}

// Filter generated keys through the page’s schema bounds: an overlong workspace id must not reject the whole init frame.
export function pageStorageKeysForRoute(hostId: string, routePathname: string): string[] {
  if (isAppPagePathname(routePathname)) {
    return [...APP_PAGE_STORAGE_KEYS]
  }
  const workspace = pageRouteWorkspace(routePathname)
  const group = pageRouteScope(routePathname, 'group')
  const scoped = [
    ...(workspace === null || workspace.hostId !== hostId
      ? []
      : WORKSPACE_KEY_PREFIXES.map((prefix) =>
          workspaceScopedKey(prefix, hostId, workspace.worktreeId)
        )),
    ...(group === null || group.hostId !== hostId
      ? []
      : [closedBotGroupThreadsStorageKey(hostId, group.id)])
  ]
  return [...PAGE_STORAGE_EXACT_KEYS, `orca:pins:${hostId}`, ...scoped].filter(isPageStorageKey)
}

// Narrow key shapes to this host/workspace; host-area pages additionally reach this host’s other workspaces.
export function isPageStorageKeyForRoute(
  key: string,
  hostId: string,
  routePathname: string,
  hostArea = false
): boolean {
  return (
    key.length <= PAGE_STORAGE_MAX_KEY_CHARS &&
    (pageStorageKeysForRoute(hostId, routePathname).includes(key) ||
      (hostArea && isHostWorkspaceStorageKey(key, hostId)))
  )
}

// Refuse writes to oversized values omitted from init, including from old pages that ignore storageOversize; otherwise default data could overwrite the native journal.
export function pageMayWriteStorageKey(
  key: string,
  hostId: string,
  route: { pathname: string } | null,
  held: PageStorageForInit,
  hostArea = false
): boolean {
  return (
    route !== null &&
    isPageStorageKeyForRoute(key, hostId, route.pathname, hostArea) &&
    !held.storageOversize.includes(key)
  )
}

export type PageStorageForInit = {
  storage: Readonly<Record<string, string>>
  storageOversize: readonly string[]
}

// Omit oversized values so one large journal cannot reject all of init; report value-cap drops as unwritable to prevent empty page state overwriting native operation ids.
// Entry-cap drops remain writable because their values fit; only missing oversized contents make replacement destructive.
export function pageStorageEntriesForInit(held: Readonly<Record<string, string>>): {
  entries: Record<string, string>
  dropped: string[]
  oversize: string[]
} {
  const entries: Record<string, string> = {}
  const dropped: string[] = []
  const oversize: string[] = []
  for (const [key, value] of Object.entries(held)) {
    if (value.length > PAGE_STORAGE_MAX_VALUE_CHARS) {
      dropped.push(key)
      oversize.push(key)
      continue
    }
    if (Object.keys(entries).length >= PAGE_STORAGE_MAX_ENTRIES) {
      dropped.push(key)
      continue
    }
    entries[key] = value
  }
  return { entries, dropped, oversize }
}
