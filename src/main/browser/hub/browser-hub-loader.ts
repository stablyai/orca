import type { WebContents } from 'electron'
import { access } from 'node:fs/promises'
import type * as BrowserHubModule from './browser-hub'
import type { BrowserSessionProfile } from '#shared/browser/workspaces/browser-workspace-types'
import { getOrcaProfileBrowserDefaultPartition } from '#shared/orca-profiles/orca-profiles'
import { hasPersistedBrowserExtensionFiles } from '../extensions/browser-extension-support'
import type { SavedBrowserTabsSource } from '../extensions/tabs-and-windows/browser-extension-discarded-tabs'

export type BrowserHub = typeof BrowserHubModule

export class BrowserHubClosedError extends Error {
  constructor() {
    super('browser_hub_closed')
  }
}

type BrowserHubStartup = {
  orcaProfileId: string
  /** Profile-scoped setup the hub needs before any page, IPC or command may use it. */
  start(hub: BrowserHub): Promise<void>
}

// Keep partially started sessions available for teardown and network changes.
let started: BrowserHub | null = null
let loaded: BrowserHub | null = null
let loading: Promise<BrowserHub> | null = null
let closed = false
const startup = Promise.withResolvers<BrowserHubStartup | null>()
let orcaProfileId: string | null = null
const onLoaded = new Set<(hub: BrowserHub) => void>()

export function configureBrowserHubStartup(config: BrowserHubStartup): void {
  orcaProfileId = config.orcaProfileId
  startup.resolve(config)
}

export function getLoadedBrowserHub(): BrowserHub | null {
  return loaded
}

export function reverifyStartedBrowserWebRtcPolicies(): void {
  started?.reverifyLocalBrowserWebRtcPolicies()
}

export function isBrowserHubLoading(): boolean {
  return loading !== null && loaded === null
}

/** Runs `configure` now if the hub is loaded, else once it loads; returns a cancel for pending runs. */
export function whenBrowserHubLoaded(configure: (hub: BrowserHub) => void): () => void {
  if (closed) {
    return () => {}
  }
  if (loaded) {
    configure(loaded)
    return () => {}
  }
  onLoaded.add(configure)
  return () => {
    onLoaded.delete(configure)
  }
}

/** Window renderers host browser client pages only once the hub exists. */
export function installBrowserClientPagesWhenHubLoads(
  renderer: WebContents,
  options: { primary: boolean }
): void {
  const cancel = whenBrowserHubLoaded((hub) => {
    if (!renderer.isDestroyed()) {
      hub.installRendererBrowserClientPages(renderer, options)
    }
  })
  renderer.once('destroyed', cancel)
}

/** Loads and starts the browser hub once; a failed load is retried by the next caller. */
export function loadBrowserHub(): Promise<BrowserHub> {
  if (closed) {
    return Promise.reject(new BrowserHubClosedError())
  }
  if (loaded) {
    return Promise.resolve(loaded)
  }
  loading ??= startup.promise
    .then(async (config) => {
      if (!config || closed) {
        throw new BrowserHubClosedError()
      }
      const hub = await import('./browser-hub')
      if (closed) {
        throw new BrowserHubClosedError()
      }
      started = hub
      await config.start(hub)
      if (closed) {
        throw new BrowserHubClosedError()
      }
      loaded = hub
      const configures = [...onLoaded]
      onLoaded.clear()
      for (const configure of configures) {
        try {
          configure(hub)
        } catch (error) {
          console.error('[browser-hub] configure failed:', error)
        }
      }
      return hub
    })
    .catch((error: unknown) => {
      loading = null
      throw error
    })
  return loading
}

/** Cancel pending imports. If setup already started, join it inside the quit teardown deadline. */
export function closeBrowserHubLoader(): Promise<BrowserHub> | null {
  closed = true
  startup.resolve(null)
  onLoaded.clear()
  const hub = started
  if (!hub) {
    return null
  }
  // Even a failed setup can own sessions that need flushing.
  return loading?.catch(() => hub) ?? Promise.resolve(hub)
}

/** What the session registry lists before it loads: startup loads it whenever saved profile metadata exists. */
export function browserSessionProfilesBeforeHubLoad(): BrowserSessionProfile[] {
  if (!orcaProfileId) {
    return []
  }
  return [
    {
      id: 'default',
      scope: 'default',
      partition: getOrcaProfileBrowserDefaultPartition(orcaProfileId),
      label: 'Default',
      source: null
    }
  ]
}

function hasSavedBrowserTabs(savedBrowserTabs: SavedBrowserTabsSource): boolean {
  return savedBrowserTabs.getWorkspaceSessionHostIds().some((hostId) => {
    const state = savedBrowserTabs.getWorkspaceSession(hostId)
    return (
      Object.values(state.browserTabsByWorktree ?? {}).some((tabs) => tabs.length > 0) ||
      Object.values(state.browserPagesByWorkspace ?? {}).some((pages) => pages.length > 0)
    )
  })
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch (error) {
    // Unreadable is not absent: load the hub rather than hide saved state.
    return !(error instanceof Error && 'code' in error && error.code === 'ENOENT')
  }
}

/** Local profile files (saved profiles, extensions, route cleanup) that require loading the hub. */
export async function browserHubNeededFromLocalFiles(options: {
  browserSessionMetaFile: string
  routeMaintenance: Promise<boolean>
}): Promise<boolean> {
  const [hasMeta, hasExtensions, hasRouteWork] = await Promise.all([
    fileExists(options.browserSessionMetaFile),
    hasPersistedBrowserExtensionFiles(),
    options.routeMaintenance
  ])
  return hasMeta || hasExtensions || hasRouteWork
}

/** Saved tabs, profiles, extensions and outstanding route cleanup need the hub at startup. */
export async function browserHubNeededAtStartup(options: {
  savedBrowserTabs: SavedBrowserTabsSource
  browserSessionMetaFile: string
  routeMaintenance: Promise<boolean>
  isServeMode: boolean
}): Promise<boolean> {
  if (options.isServeMode || hasSavedBrowserTabs(options.savedBrowserTabs)) {
    return true
  }
  return browserHubNeededFromLocalFiles(options)
}
