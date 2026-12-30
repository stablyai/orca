import type { BrowserSessionProfileChange } from '#shared/browser/workspaces/browser-workspace-types'
import { webContents } from 'electron'
import { sendToAllFullWindows } from '../window/app-window-routing'
import { isDeepStrictEqual } from 'node:util'
import { BACKEND_BROWSER_ROWS } from '#shared/backend/backend-runtime-contract'
import type { BrowserRowChanges } from '../backend/backend-browser-rows'
import type { BrowserTabLiveRowFields } from '../browser/guest-lifecycle/manager/browser-tab-live-row-fields'
import { whenBrowserHubLoaded, type BrowserHub } from '../browser/hub/browser-hub-loader'
import type { BackendSupervisor } from './backend-supervisor'

type Rows = Map<string, BrowserTabLiveRowFields>
let notify: ((id?: string) => void) | undefined

export function notifyBackendBrowserTabsChanged(id?: string): void {
  notify?.(id)
}

function readRows(hub: BrowserHub, changed: Set<string> | null) {
  const manager = hub.browserManager
  const groups = new Map<string, { worktree: string; pages: string[] }>()
  for (const page of manager.getWebContentsIdByTabId().keys()) {
    const id = manager.getWorktreeIdForTab(page)
    if (!id || (changed && !changed.has(id))) {
      continue
    }
    const tab = manager.getWorkspaceIdForPage(page) ?? page
    const group = groups.get(tab) ?? { worktree: id, pages: [] }
    group.pages.push(page)
    groups.set(tab, group)
  }
  for (const [tab, id] of manager.windowPageRows.mutedTabs()) {
    if (id && (!changed || changed.has(id)) && !groups.has(tab)) {
      groups.set(tab, { worktree: id, pages: [] })
    }
  }
  const result = new Map<string, { pages: Rows; tabs: Rows }>()
  const guest = (page: string) => {
    const id = manager.getGuestWebContentsId(page)
    return id === null ? null : (webContents.fromId(id) ?? null)
  }
  for (const [tab, { worktree, pages }] of groups) {
    const rows = result.get(worktree) ?? { pages: new Map(), tabs: new Map() }
    result.set(worktree, rows)
    const audio = {
      ...(pages.some((id) => manager.getBrowserPageAudioRowFields(id).audible)
        ? { audible: true as const }
        : {}),
      ...(manager.isBrowserTabAudioMuted(tab) ? { audioMuted: true as const } : {})
    }
    rows.tabs.set(tab, { certificateFailure: null, ...audio })
    for (const page of pages) {
      rows.pages.set(page, hub.readBrowserTabLiveRowFields(manager, guest, tab, page, audio))
    }
  }
  return result
}

function difference(before?: Rows, after?: Rows): BrowserRowChanges['pages'] {
  const delta: BrowserRowChanges['pages'] = []
  for (const [id, row] of after ?? []) {
    if (!isDeepStrictEqual(before?.get(id), row)) {
      delta.push([id, row])
    }
  }
  for (const id of before?.keys() ?? []) {
    if (!after?.has(id)) {
      delta.push([id, null])
    }
  }
  return delta
}

export function installBackendBrowserRows(backend: Pick<BackendSupervisor, 'callRuntimeControl'>) {
  let hub: BrowserHub | undefined
  let connected = false
  let queued = false
  let sending: Promise<unknown> | undefined
  let replay = true
  const dirty = new Set<string>()
  const notices = new Set<string | undefined>()
  const sent: ReturnType<typeof readRows> = new Map()

  function publishProfiles(loaded: BrowserHub, profilesChanged?: BrowserSessionProfileChange) {
    // A deletion can finish after its backend has gone. Notify local windows at commit.
    if (profilesChanged) {
      sendToAllFullWindows('browser:session:profilesChanged')
    }
    if (!connected) {
      return
    }
    const changes: BrowserRowChanges = {
      pages: [],
      tabs: [],
      worktrees: [],
      notifications: [],
      profiles: loaded.browserSessionRegistry
        .listProfiles()
        .map(({ id, label, scope }) => ({ id, label, scope })),
      profilesChanged
    }
    void backend.callRuntimeControl(BACKEND_BROWSER_ROWS, changes).catch(() => {})
  }

  function flush(recovering: boolean) {
    queued = false
    if (!hub || !connected) {
      return
    }
    const changes: BrowserRowChanges = {
      pages: [],
      tabs: [],
      worktrees: [],
      notifications: [...notices]
    }
    notices.clear()
    const rows = replay || dirty.size ? readRows(hub, replay ? null : dirty) : undefined
    if (rows) {
      if (replay) {
        publishProfiles(hub)
        for (const id of rows.keys()) {
          dirty.add(id)
        }
        replay = false
      }
      for (const id of dirty) {
        const next = rows.get(id)
        const prev = sent.get(id)
        const pages = difference(prev?.pages, next?.pages)
        const tabs = difference(prev?.tabs, next?.tabs)
        if (!pages.length && !tabs.length) {
          continue
        }
        changes.pages.push(...pages)
        changes.tabs.push(...tabs)
        changes.worktrees.push(id)
      }
      dirty.clear()
    }
    if (!changes.worktrees.length && !changes.notifications.length) {
      return
    }
    // Only one batch uses the reserved row channel. New edits coalesce until its reply.
    const pending = backend.callRuntimeControl(BACKEND_BROWSER_ROWS, changes)
    sending = pending
    const settle = (accepted: boolean) => {
      if (sending !== pending) {
        return
      }
      sending = undefined
      const changed = dirty.size || notices.size
      for (const id of changes.worktrees) {
        const next = rows?.get(id)
        if (!accepted) {
          dirty.add(id)
        } else if (next) {
          sent.set(id, next)
        } else {
          sent.delete(id)
        }
      }
      if (!accepted) {
        for (const id of changes.notifications) {
          notices.add(id)
        }
      }
      // Reconcile a rejected batch once even if the last page closed silently.
      if (changed || (!accepted && !recovering)) {
        schedule(!changed)
      }
    }
    void pending.then(
      () => settle(true),
      () => settle(false)
    )
  }
  function schedule(recovering = false) {
    if (connected && hub && !queued && !sending) {
      queued = true
      queueMicrotask(() => flush(recovering))
    }
  }
  const unsubscribe = whenBrowserHubLoaded((loaded) => {
    hub = loaded
    loaded.browserSessionRegistry.onProfilesChanged = (change) =>
      publishProfiles(loaded, change ?? {})
    hub.browserManager.setWindowPageRowChangedListener((id) => {
      dirty.add(id)
      schedule()
    })
    notify = (id) => {
      notices.add(id)
      schedule()
    }
    hub.browserManager.setBrowserGuestStateChangedListener(notify)
    schedule()
  })
  return {
    connectionChanged(next: boolean) {
      if (connected === next) {
        return
      }
      connected = next
      sending = undefined
      sent.clear()
      dirty.clear()
      notices.clear()
      replay = true
      schedule()
    },
    dispose() {
      connected = false
      sending = undefined
      unsubscribe()
      notify = undefined
      hub?.browserManager.setWindowPageRowChangedListener(null)
      hub?.browserManager.setBrowserGuestStateChangedListener(null)
      if (hub) {
        hub.browserSessionRegistry.onProfilesChanged = null
      }
      hub = undefined
      sent.clear()
    }
  }
}
