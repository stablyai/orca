import { describe, expect, it } from 'vitest'
import {
  CHAT_ANNOTATIONS_STORAGE_PREFIX,
  CHAT_RECOVERY_PREFIXES,
  closedBotGroupThreadsStorageKey,
  isHostWorkspaceStorageKey,
  isPageStorageKey,
  isPageStorageKeyForRoute,
  pageReadsStorageKey,
  pageRouteWorkspace,
  pageStorageEntriesForInit,
  pageStorageKeysForRoute,
  PAGE_STORAGE_MAX_VALUE_CHARS,
  workspaceScopedKey
} from './page-storage-keys'

const HOST_ROUTE = '/h/host-1'
const SESSION_ROUTE = '/h/host-1/session/wt-1'

describe('the keys a page may read and write', () => {
  it('refuses the rest of the namespace', () => {
    // A broad orca: prefix would let pages rewrite native pairings and push registrations.
    for (const key of [
      'orca:remotePushHostRegistrations',
      'orca:pushServiceNotificationsEnabled',
      'orca:home-snapshot:v1',
      'orca:hosts'
    ]) {
      expect(isPageStorageKey(key), key).toBe(false)
    }
  })

  it('refuses a key that only starts like an allowlisted one', () => {
    expect(isPageStorageKey('orca:last-visited-worktree:other')).toBe(false)
    expect(isPageStorageKey('not-orca:pins:host-1')).toBe(false)
  })
})

describe('the workspace a route names', () => {
  it('reads the session route, decoded as the router decodes it', () => {
    expect(pageRouteWorkspace('/h/host-1/session/wt-1')).toEqual({
      hostId: 'host-1',
      worktreeId: 'wt-1'
    })
    expect(pageRouteWorkspace('/h/host%201/session/folder%3A%2Ftmp%2Fa')).toEqual({
      hostId: 'host 1',
      worktreeId: 'folder:/tmp/a'
    })
  })

  it('answers null for every other shape, so no other route is handed a workspace key', () => {
    for (const pathname of [
      '/h/host-1',
      '/h/host-1/tasks',
      '/h/host-1/files/wt-1',
      '/h/host-1/review/wt-1',
      '/h/host-1/files/preview/wt-1',
      '/h/host-1/session/',
      '/h//session/wt-1',
      'h/host-1/session/wt-1'
    ]) {
      expect(pageRouteWorkspace(pathname), pathname).toBeNull()
    }
  })

  it('answers null for a stray percent rather than throwing inside the init build', () => {
    expect(pageRouteWorkspace('/h/host-1/session/%zz')).toBeNull()
  })
})

describe('the allowlist narrowed to one session', () => {
  it("refuses another host's pinned list, which the shape check alone admits", () => {
    expect(isPageStorageKey('orca:pins:host-2')).toBe(true)
    expect(isPageStorageKeyForRoute('orca:pins:host-2', 'host-1', SESSION_ROUTE)).toBe(false)
  })

  it("refuses another workspace's chat tabs, which the shape check alone admits", () => {
    // Scope workspace keys so a page cannot rewrite its neighbor’s chat tabs.
    expect(isPageStorageKey('orca:nativeChatTabs:host-1:wt-2')).toBe(true)
    expect(
      isPageStorageKeyForRoute('orca:nativeChatTabs:host-1:wt-2', 'host-1', SESSION_ROUTE)
    ).toBe(false)
    expect(
      isPageStorageKeyForRoute('orca:nativeChatTabs:host-1:wt-1', 'host-1', SESSION_ROUTE)
    ).toBe(true)
  })

  it('refuses a workspace key on a route that names no workspace', () => {
    expect(isPageStorageKeyForRoute('orca:nativeChatTabs:host-1:wt-1', 'host-1', HOST_ROUTE)).toBe(
      false
    )
  })
})

describe('closed bot group thread preferences', () => {
  const route = '/h/host%201/group/group%3Aone'
  const key = closedBotGroupThreadsStorageKey('host 1', 'group:one')

  it('scopes standalone group routes to one host and group, while allowing host-area routes for that host only', () => {
    expect(pageStorageKeysForRoute('host 1', route)).toContain(key)
    expect(isPageStorageKeyForRoute(key, 'host 1', route)).toBe(true)
    expect(isPageStorageKeyForRoute(key, 'host 2', route)).toBe(false)
    expect(isPageStorageKeyForRoute(key, 'host 1', '/h/host%201/group/group%3Atwo')).toBe(false)
    expect(isPageStorageKeyForRoute(key, 'host 1', '/h/host%201/session/group%3Aone')).toBe(false)

    // In-document navigation from /h/[hostId] opens group rooms under the host-area WebView.
    expect(isHostWorkspaceStorageKey(key, 'host 1')).toBe(true)
    expect(isHostWorkspaceStorageKey(key, 'host 2')).toBe(false)
    expect(isPageStorageKeyForRoute(key, 'host 1', '/h/host%201', true)).toBe(true)
    expect(isPageStorageKeyForRoute(key, 'host 2', '/h/host%202', true)).toBe(false)
    expect(isPageStorageKeyForRoute(key, 'host 1', '/h/host%201', false)).toBe(false)
  })

})

describe('chat annotations storage slot', () => {
  it.each(Object.values(CHAT_RECOVERY_PREFIXES))(
    'restricts %s to this workspace and hides it from older pages',
    (prefix) => {
      const recovery = workspaceScopedKey(prefix, 'host-1', 'wt-1')
      expect(isPageStorageKeyForRoute(recovery, 'host-1', SESSION_ROUTE)).toBe(true)
      expect(isPageStorageKeyForRoute(recovery, 'host-2', SESSION_ROUTE)).toBe(false)
      expect(isPageStorageKeyForRoute(recovery, 'host-1', '/h/host-1/session/wt-2')).toBe(false)
      expect(pageReadsStorageKey(recovery, [CHAT_ANNOTATIONS_STORAGE_PREFIX])).toBe(false)
      expect(pageReadsStorageKey(recovery, [prefix])).toBe(true)
    }
  )

  const key = workspaceScopedKey(CHAT_ANNOTATIONS_STORAGE_PREFIX, 'host-1', 'wt-1')

  it('scopes the isolated annotations slot per host/workspace and negotiates it for newer pages only', () => {
    expect(isPageStorageKey(key)).toBe(true)
    expect(pageStorageKeysForRoute('host-1', SESSION_ROUTE)).toContain(key)
    expect(isPageStorageKeyForRoute(key, 'host-1', SESSION_ROUTE)).toBe(true)
    expect(isPageStorageKeyForRoute(key, 'host-2', SESSION_ROUTE)).toBe(false)
    expect(isPageStorageKeyForRoute(key, 'host-1', '/h/host-1/session/wt-2')).toBe(false)
    expect(pageReadsStorageKey(key, null)).toBe(false)
    expect(pageReadsStorageKey(key, [CHAT_ANNOTATIONS_STORAGE_PREFIX])).toBe(true)
  })
})

describe('persisted browser view mode storage key', () => {
  it('allows session pages to read/write orca:browserViewModes only when negotiated', () => {
    expect(isPageStorageKey('orca:browserViewModes')).toBe(true)
    expect(isPageStorageKeyForRoute('orca:browserViewModes', 'host-1', SESSION_ROUTE)).toBe(true)
    expect(pageReadsStorageKey('orca:browserViewModes', null)).toBe(false)
    expect(pageReadsStorageKey('orca:browserViewModes', ['orca:browserViewModes'])).toBe(true)
  })
})

describe('what init may carry', () => {
  it('keeps an ordinary value and names the oversized value it drops', () => {
    const held = {
      'orca:terminalTextScale': '1',
      'orca:mobileStructuredSendOperations:v1': 'x'.repeat(PAGE_STORAGE_MAX_VALUE_CHARS + 1)
    }
    const { entries, dropped } = pageStorageEntriesForInit(held)
    expect(Object.keys(entries)).toEqual(['orca:terminalTextScale'])
    expect(dropped).toEqual(['orca:mobileStructuredSendOperations:v1'])
  })
})
