import { z } from 'zod'
import { memoizeSuccessfulLoad } from '#shared/concurrency/memoize-successful-load'
import type { NativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { setPluginChordSource } from '../plugins/commands/plugin-chord-claims'
import {
  PluginDesktopState,
  PLUGIN_DESKTOP_METHOD,
  type PluginDesktopAction,
  type PluginDesktopRequest
} from '../plugins/plugin-desktop-snapshot'
import { protocol } from 'electron'
import { PLUGIN_IMAGE_SCHEME } from '#shared/plugins/images/plugin-image-url'
import type * as GuestSessions from '../plugins/panels/guest-isolation/plugin-frame-guest-sessions'
import { mainProcessState } from '../startup/main-process-state'
import type { BackendSupervisor } from './backend-supervisor'
import { setMainPluginLanguagePacks, setMainUiLanguage } from '../i18n/main-i18n'

export function installBackendPluginHost(
  backend: BackendSupervisor,
  settings: NativeSettingsProjection
) {
  const state = new PluginDesktopState()
  const send = (request: PluginDesktopRequest, signal?: AbortSignal) =>
    backend.callRuntimeControl(PLUGIN_DESKTOP_METHOD, request, signal)
  const unsubscribe = backend.onConnectionStateChanged((next) => {
    if (!next.connected) {
      state.disconnect()
    }
  })
  setPluginChordSource(state.chords)
  protocol.handle(PLUGIN_IMAGE_SCHEME, async (request) => {
    try {
      const raw = await send(
        {
          kind: 'image',
          method: request.method,
          url: request.url,
          range: request.headers.get('range')
        },
        request.signal
      )
      if (raw) {
        const { bytes, headers, status } = z
          .object({
            bytes: z.instanceof(Uint8Array).nullable(),
            headers: z.record(z.string(), z.string()),
            status: z.number()
          })
          .parse(raw)
        return new Response(bytes ? new Uint8Array(bytes) : null, { headers, status })
      }
    } catch {}
    return new Response(null, { status: 404 })
  })
  let guests: typeof GuestSessions | undefined
  const load = memoizeSuccessfulLoad(async () => {
    const [sessions, diagnostics, theme] = await Promise.all([
      import('../plugins/panels/guest-isolation/plugin-frame-guest-sessions'),
      import('../plugins/panels/guest-isolation/plugin-frame-guest-diagnostics'),
      import('../plugins/panels/guest-isolation/plugin-frame-theme-snapshot')
    ])
    diagnostics.setPluginFrameGuestLogSink((pluginKey) => (level, line) => {
      if (state.available() && state.findApprovedPlugin(pluginKey)) {
        void send({ kind: 'log', pluginKey, level, line }).catch(() => {})
      }
    })
    sessions.configurePluginFrameGuests({
      findApprovedPlugin: state.findApprovedPlugin,
      listPluginKeys: state.listPluginKeys,
      available: state.available,
      revision: state.revision,
      isKillListed: state.isKillListed,
      getKeybindings: () => mainProcessState.core.keybindings?.getOverrides(),
      getFloatingWorkspaceShortcutsActive: () =>
        mainProcessState.core.keybindings?.committedFloatingWorkspaceShortcutsActive() === true,
      verifyTree: async ({ pluginKey, rootDir, contentHash }) => {
        const result = await send({ kind: 'verify', pluginKey, rootDir, contentHash })
        if (result === null && contentHash === null) {
          return null
        }
        return new Map(z.array(z.tuple([z.string(), z.string()])).parse(result))
      }
    })
    guests = sessions
    await sessions.revokeUnapprovedPluginFrames()
    return { sessions, theme }
  })
  return {
    async handle(raw: unknown, signal?: AbortSignal) {
      if (signal?.aborted) {
        return null
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Private control channel from the desktop core only.
      const action = raw as PluginDesktopAction
      if (action.kind === 'snapshot') {
        const { snapshot } = action
        state.replace(snapshot)
        if (guests) {
          void guests.revokeUnapprovedPluginFrames()
        } else if (snapshot.blocked.length) {
          void load().catch((error: unknown) =>
            console.warn('[plugins] frame cleanup failed:', error)
          )
        }
        if (setMainPluginLanguagePacks(snapshot.languages)) {
          await setMainUiLanguage(settings.getSettings().uiLanguage)
          const [{ rebuildAppMenu }, { rebuildSystemTrayMenu }] = await Promise.all([
            import('../menu/register-app-menu'),
            import('../tray/system-tray')
          ])
          rebuildAppMenu()
          rebuildSystemTrayMenu()
        }
        return true
      }
      if (action.kind === 'dev') {
        const plugin = state.findApprovedPlugin(action.params.pluginKey)
        const { runPluginDevTool } = await import('../plugins/view/plugin-view-desktop-host')
        if (
          action.method !== 'shotReplay' &&
          state.findApprovedPlugin(action.params.pluginKey) !== plugin
        ) {
          throw new Error('Plugin unavailable')
        }
        return runPluginDevTool(action, state, send, signal)
      }
      if (action.kind === 'inspect') {
        const plugin = state.findApprovedPlugin(action.pluginKey)
        if (!plugin) {
          return 0
        }
        const { openPluginFrameGuestDevTools } =
          await import('../plugins/panels/guest-isolation/plugin-frame-guest-diagnostics')
        return !signal?.aborted &&
          state.available() &&
          state.findApprovedPlugin(action.pluginKey) === plugin
          ? openPluginFrameGuestDevTools(action.pluginKey)
          : 0
      }
      if (action.kind !== 'prepare' && action.kind !== 'clear') {
        const approval = state.approval(action.pluginKey)
        const { runPluginWindowAction } = await import('./backend-plugin-window-actions')
        return runPluginWindowAction(
          action,
          signal,
          () => approval !== undefined && state.approval(action.pluginKey) === approval,
          state.findApprovedPlugin(action.pluginKey)?.manifest.name
        )
      }
      const { sessions, theme } = await load()
      if (signal?.aborted) {
        return null
      }
      if (action.kind === 'clear') {
        await sessions.clearPluginFrameStorage(action.pluginKey)
        return true
      }
      if (!state.available()) {
        return null
      }
      theme.notePluginFrameTheme(action.theme ?? undefined)
      const plugin = state.findApprovedPlugin(action.pluginKey)
      const guest = await sessions.preparePluginFrameGuest(
        action.pluginKey,
        action.surface,
        action.id
      )
      return !signal?.aborted &&
        state.available() &&
        plugin &&
        state.findApprovedPlugin(action.pluginKey) === plugin
        ? guest
        : null
    },
    dispose() {
      state.disconnect()
      unsubscribe()
      protocol.unhandle(PLUGIN_IMAGE_SCHEME)
      setPluginChordSource(null)
    }
  }
}
