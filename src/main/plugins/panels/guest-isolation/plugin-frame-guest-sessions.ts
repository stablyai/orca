import type { PluginFrameTreeVerifier } from '../frame-serving/plugin-frame-integrity'
import { app, session as electronSession, type Session, type WebContents } from 'electron'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  PLUGIN_FRAME_SCHEME,
  pluginFrameKey,
  pluginFramePartition,
  pluginDeclarativeHostUrl,
  pluginFrameUrl,
  readPluginFramePartitionKey
} from '../../../../shared/plugins/frames/plugin-frame-guest'
import type { PluginFrameGuest } from '../../../../shared/plugins/frames/plugin-frame-bridge'
import type { PluginFrameSurface } from '../../../../shared/plugins/frames/plugin-panel-shell'
import type { ValidDiscoveredPlugin } from '../../discovery/plugin-discovery'
import { pluginFrameContentRevision } from '../../development/plugin-dev-revision'
import type { KeybindingOverrides } from '../../../../shared/keybindings/types'
import { createPluginFrameRequestHandler } from '../plugin-frame-protocol'
import { pluginFrameAttachKey } from './plugin-frame-request-policy'
import { applyPluginFrameSessionPolicies } from './plugin-frame-session-policies'
import {
  closePluginFrameGuests,
  installPluginFrameGuestPolicies
} from './plugin-frame-guest-policies'
import { setPluginFrameGuestHooks } from './plugin-frame-guest-registry'
import { installPluginFrameGuestDiagnostics } from './plugin-frame-guest-diagnostics'
import { currentPluginFrameThemeSnapshot } from './plugin-frame-theme-snapshot'
import {
  clearPartitionStorageAndCacheSettled,
  clearPendingFrameClearMarker,
  FrameStorageOpQueue,
  hasPendingFrameClearMarker,
  hasPersistedFramePartition,
  markPendingFrameClear,
  startPluginFrameRefusingProxy
} from './plugin-frame-storage-cleanup'

/**
 * One locked-down session per plugin for its `<webview>` frames (plugin-isolated-frames.md):
 * served only from the plugin root, network cancelled at the session, a refusing proxy for what
 * webRequest never sees, no permissions (copy works only on a gesture), no downloads.
 */

export type PluginFrameGuestSource = {
  /** Installed, enabled and consented; null otherwise. */
  findApprovedPlugin: (pluginKey: string) => ValidDiscoveredPlugin | null
  listPluginKeys: () => readonly string[]
  available?: () => boolean
  revision?: (pluginKey: string) => string | undefined
  verifyTree?: PluginFrameTreeVerifier
  /** Kill-listed plugins also lose their frame storage. */
  isKillListed?: (pluginKey: string) => boolean
  getKeybindings?: () => KeybindingOverrides | undefined
  getFloatingWorkspaceShortcutsActive?: () => boolean
}

let source: PluginFrameGuestSource | null = null
const sessionsByKey = new Map<string, Promise<Session>>()
const readyKeys = new Set<string>()
const keyBySession = new WeakMap<Session, string>()
const pluginKeyByFrameKey = new Map<string, string>()
const killListCleared = new Set<string>()
const dirtyFrameKeys = new Set<string>()
const frameStorageQueue = new FrameStorageOpQueue()
let stopServiceBinding: (() => void) | null = null

export function configurePluginFrameGuests(next: PluginFrameGuestSource | null): void {
  source = next
}

type PluginFrameGuestService = {
  findApprovedPlugin: (
    pluginKey: string,
    allowRefreshPause?: boolean
  ) => ValidDiscoveredPlugin | null
  getDiscovered: () => readonly { pluginKey?: string }[]
  onChanged: (listener: () => void) => () => void
  options: {
    getPluginKillListEntry?: (pluginKey: string) => unknown
    getKeybindings?: () => KeybindingOverrides | undefined
    getFloatingWorkspaceShortcutsActive?: () => boolean
  }
}

/** Serves the plugin service's approved plugins, and revokes guests whenever approval changes. */
export function bindPluginFrameGuests(service: PluginFrameGuestService): void {
  configurePluginFrameGuests({
    // Why the refresh pause: a refresh (any worker start, crash or reap) briefly marks every plugin
    // unready; guests must not be closed, refused or 404d for that.
    findApprovedPlugin: (pluginKey) => service.findApprovedPlugin(pluginKey, true),
    listPluginKeys: () =>
      service.getDiscovered().flatMap((plugin) => (plugin.pluginKey ? [plugin.pluginKey] : [])),
    isKillListed: (pluginKey) => Boolean(service.options.getPluginKillListEntry?.(pluginKey)),
    getKeybindings: () => service.options.getKeybindings?.(),
    getFloatingWorkspaceShortcutsActive: () =>
      service.options.getFloatingWorkspaceShortcutsActive?.() === true
  })
  // Re-binding (window reload, tests) must not stack listeners on the old service.
  stopServiceBinding?.()
  stopServiceBinding = service.onChanged(() => void revokeUnapprovedPluginFrames())
}

export function findApprovedPluginByFrameKey(frameKey: string): ValidDiscoveredPlugin | null {
  const pluginKey = source?.listPluginKeys().find((key) => pluginFrameKey(key) === frameKey)
  return pluginKey ? (source?.findApprovedPlugin(pluginKey) ?? null) : null
}

async function configureSession(frameKey: string): Promise<Session> {
  const sess = electronSession.fromPartition(pluginFramePartition(frameKey))
  const port = await startPluginFrameRefusingProxy()
  // Why `<-loopback>`: Chromium bypasses proxies for loopback by default, which would let
  // TURN-over-TCP reach local listeners directly.
  await sess.setProxy({
    mode: 'fixed_servers',
    proxyRules: `127.0.0.1:${port}`,
    proxyBypassRules: '<-loopback>'
  })
  if (!sess.protocol.isProtocolHandled(PLUGIN_FRAME_SCHEME)) {
    sess.protocol.handle(
      PLUGIN_FRAME_SCHEME,
      createPluginFrameRequestHandler(
        {
          findApprovedPluginByFrameKey: (key) =>
            source?.available?.() === false ? null : findApprovedPluginByFrameKey(key),
          verifyTree: source?.verifyTree,
          stillApproved: source?.available
            ? (plugin) => {
                const current =
                  source?.available?.() === true && source.findApprovedPlugin(plugin.pluginKey)
                return (
                  !!current &&
                  current.rootDir === plugin.rootDir &&
                  current.contentHash === plugin.contentHash
                )
              }
            : undefined,
          currentTheme: currentPluginFrameThemeSnapshot,
          log: (pluginKey, line) => console.warn(`[plugins] ${pluginKey}: ${line}`),
          readDeclarativeRuntime
        },
        frameKey
      )
    )
  }
  applyPluginFrameSessionPolicies(sess, frameKey)
  await sess.closeAllConnections()
  keyBySession.set(sess, frameKey)
  return sess
}

function ensureSession(frameKey: string): Promise<Session> {
  const existing = sessionsByKey.get(frameKey)
  if (existing) {
    return existing
  }
  const pending = configureSession(frameKey).catch((error: unknown) => {
    sessionsByKey.delete(frameKey)
    throw error
  })
  sessionsByKey.set(frameKey, pending)
  return pending
}

// Why the app path: resources/ ships inside app.asar, and dev and e2e run from the checkout.
const readDeclarativeRuntime = (): Promise<Uint8Array> =>
  readFile(join(app.getAppPath(), 'resources', 'plugins', 'declarative', 'orca-runtime.mjs'))

/** The URL a contribution's guest loads: its HTML entry, or Orca's host page for a module. */
function contributionUrl(
  plugin: ValidDiscoveredPlugin,
  frameKey: string,
  surface: PluginFrameSurface,
  contributionId: string
): string | null {
  if (surface === 'editor') {
    const editor = plugin.manifest.contributes.customEditors.find((e) => e.id === contributionId)
    return editor ? pluginFrameUrl(frameKey, editor.entry) : null
  }
  const panel = plugin.manifest.contributes.panels.find((e) => e.id === contributionId)
  return !panel
    ? null
    : panel.ui === 'components'
      ? pluginDeclarativeHostUrl(frameKey, panel.entry)
      : pluginFrameUrl(frameKey, panel.entry)
}

// Part of the guest URL, so an update or a dev edit remounts the guest, and nothing else does.
const withRevision = (url: string, plugin: ValidDiscoveredPlugin): string =>
  `${url}${url.includes('?') ? '&' : '?'}rev=${encodeURIComponent(source?.revision?.(plugin.pluginKey) ?? pluginFrameContentRevision(plugin))}`

/** Where a desktop frame loads; null when isolation is unavailable (the caller fails closed). */
export async function preparePluginFrameGuest(
  pluginKey: string,
  surface: PluginFrameSurface,
  contributionId: string
): Promise<PluginFrameGuest | null> {
  const frameKey = pluginFrameKey(pluginKey)
  return frameStorageQueue.run(frameKey, async () => {
    const userDataPath = app.getPath('userData')
    // Unknown blocks attachment until a successful lookup, without authorizing a later clear.
    const marker = await hasPendingFrameClearMarker(userDataPath, frameKey).catch(() => null)
    if (marker === null) {
      readyKeys.delete(frameKey)
      return null
    }
    if (dirtyFrameKeys.has(frameKey) || marker) {
      readyKeys.delete(frameKey)
      if (!(await runFrameStorageClear(pluginKey, frameKey)).ok) {
        return null
      }
    }
    const plugin = source?.findApprovedPlugin(pluginKey) ?? null
    pluginKeyByFrameKey.set(frameKey, pluginKey)
    const entryUrl = plugin ? contributionUrl(plugin, frameKey, surface, contributionId) : null
    if (!plugin || !entryUrl) {
      return null
    }
    const url = withRevision(entryUrl, plugin)
    try {
      // Why before answering: the guest must never start on a session whose proxy is not pinned.
      await ensureSession(frameKey)
      readyKeys.add(frameKey)
    } catch (error) {
      console.warn(`[plugins] isolated frame session for ${pluginKey} is unavailable:`, error)
      return null
    }
    return {
      partition: pluginFramePartition(frameKey),
      url,
      ...(plugin.isDev ? { dev: true as const } : {})
    }
  })
}

function admitAttach(partition: string, src: string): boolean {
  const frameKey = pluginFrameAttachKey(readPluginFramePartitionKey(partition), src)
  return (
    frameKey !== null &&
    source?.available?.() !== false &&
    !dirtyFrameKeys.has(frameKey) &&
    readyKeys.has(frameKey) &&
    findApprovedPluginByFrameKey(frameKey) !== null
  )
}

function attachGuest(guest: WebContents, host: WebContents): boolean {
  const frameKey = keyBySession.get(guest.session)
  if (frameKey === undefined) {
    return false
  }
  if (
    dirtyFrameKeys.has(frameKey) ||
    !readyKeys.has(frameKey) ||
    (source?.available && (!source.available() || !findApprovedPluginByFrameKey(frameKey)))
  ) {
    if (!guest.isDestroyed()) {
      guest.close({ waitForBeforeUnload: false })
    }
    // Consume the event so browser security setup does not run on a closing plugin guest.
    return true
  }
  installPluginFrameGuestPolicies(
    guest,
    frameKey,
    host,
    () => source?.getKeybindings?.(),
    () => source?.getFloatingWorkspaceShortcutsActive?.() === true
  )
  const pluginKey = pluginKeyByFrameKey.get(frameKey)
  if (pluginKey) {
    installPluginFrameGuestDiagnostics(guest, frameKey, pluginKey)
  }
  return true
}

setPluginFrameGuestHooks({ admit: admitAttach, attach: attachGuest })

/** The partition's session keeps its handlers; a reinstall re-arms the rest through ensureSession. */
function forgetPluginFrameSession(pluginKey: string): void {
  const frameKey = pluginFrameKey(pluginKey)
  sessionsByKey.delete(frameKey)
  readyKeys.delete(frameKey)
  pluginKeyByFrameKey.delete(frameKey)
  killListCleared.delete(pluginKey)
}

async function runFrameStorageClear(
  pluginKey: string,
  frameKey: string,
  shouldStillClear?: () => boolean
): Promise<{ ok: true } | { ok: false; error?: unknown }> {
  const userDataPath = app.getPath('userData')
  try {
    if (shouldStillClear?.() === false) {
      return { ok: false }
    }
    const hasDisk =
      sessionsByKey.has(frameKey) || (await hasPersistedFramePartition(userDataPath, frameKey))
    if (!hasDisk && !(await hasPendingFrameClearMarker(userDataPath, frameKey))) {
      dirtyFrameKeys.delete(frameKey)
      return { ok: true }
    }
    if (shouldStillClear?.() === false) {
      return { ok: false }
    }
    // Revoke readiness and persist a pending-clear marker before clearing so failed clears block reuse even across restarts.
    readyKeys.delete(frameKey)
    dirtyFrameKeys.add(frameKey)
    await markPendingFrameClear(userDataPath, frameKey)
    if (hasDisk) {
      const sess = electronSession.fromPartition(pluginFramePartition(frameKey))
      closePluginFrameGuests(sess)
      await clearPartitionStorageAndCacheSettled(sess)
    }
    await clearPendingFrameClearMarker(userDataPath, frameKey)
    forgetPluginFrameSession(pluginKey)
    dirtyFrameKeys.delete(frameKey)
    return { ok: true }
  } catch (error) {
    if (shouldStillClear?.() !== false) {
      readyKeys.delete(frameKey)
      dirtyFrameKeys.add(frameKey)
    }
    console.warn(`[plugins] could not clear frame storage for ${pluginKey}:`, error)
    return { ok: false, error }
  }
}

/** Uninstall: the plugin's localStorage, IndexedDB, cookies and cache must not outlive it. */
export async function clearPluginFrameStorage(pluginKey: string): Promise<void> {
  const frameKey = pluginFrameKey(pluginKey)
  const res = await frameStorageQueue.run(frameKey, () => runFrameStorageClear(pluginKey, frameKey))
  if (!res.ok) {
    throw res.error instanceof Error ? res.error : new Error(`Failed to clear ${pluginKey} storage`)
  }
}

/** After any plugin change: a disabled, unconsented or kill-listed plugin keeps no live guest,
 *  and a kill-listed one loses its storage too. */
export async function revokeUnapprovedPluginFrames(): Promise<void> {
  for (const [frameKey, pending] of sessionsByKey) {
    if (findApprovedPluginByFrameKey(frameKey)) {
      continue
    }
    const sess = await pending.catch(() => null)
    // Why re-check: an approval (e.g. a reinstall) can land while the session resolves, and its
    // fresh guest must survive this stale verdict.
    if (sess && !findApprovedPluginByFrameKey(frameKey)) {
      closePluginFrameGuests(sess)
    }
  }
  await clearKillListedFrameStorage()
}

/** Every discovered plugin, not only this run's sessions: storage from an earlier run counts too. */
async function clearKillListedFrameStorage(): Promise<void> {
  for (const pluginKey of source?.listPluginKeys() ?? []) {
    if (source?.isKillListed?.(pluginKey) !== true) {
      killListCleared.delete(pluginKey)
    } else if (!killListCleared.has(pluginKey)) {
      const frameKey = pluginFrameKey(pluginKey)
      const isListed = () => source?.isKillListed?.(pluginKey) === true
      const res = await frameStorageQueue.run(frameKey, () =>
        runFrameStorageClear(pluginKey, frameKey, isListed)
      )
      if (res.ok && isListed()) {
        killListCleared.add(pluginKey)
      }
    }
  }
}
