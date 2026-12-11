import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'
import type { BrowserExtensionProfileLoads } from './browser-extension-profile-loads'

export type ProfileSessionState = {
  profile: BrowserSessionProfile
  session: Electron.Session
  /** The attach's sweep and loads; later loads wait for it. */
  loading: Promise<void>
  /** Until `loading` settles, when the attach had extensions to load. */
  loadingExtensions: boolean
  loads: BrowserExtensionProfileLoads
}

/** Per-session services and per-extension restart restore, supplied by browser-extension-startup. */
export type BrowserExtensionSessionHooks = {
  attached: (sess: Electron.Session, profileId: string, enabledExtensionIds: string[]) => void
  /** Runs after each startup load; resolves when restored state is back in place. */
  loaded: (
    sess: Electron.Session,
    profileId: string,
    extension: Electron.Extension
  ) => Promise<void>
  /** Extensions turned off: undo what `attached` added to the request path. */
  detached: (sess: Electron.Session) => void
  /** Extensions uninstalled since this session last ran; returns the ones it turned off. */
  uninstalled: (profileId: string, extensionIds: ReadonlySet<string>) => ReadonlySet<string>
  /** Called when a previously zero-extension profile attaches lazily on first extension load. */
  onDeferredAttach?: (sess: Electron.Session) => void
}

/** Profiles opened with 0 enabled extensions; attached lazily only when an extension is first loaded. */
export const deferredExtensionProfiles = new Map<string, BrowserSessionProfile>()
