import { app, nativeTheme, net } from 'electron'
import { pluginHostVersion } from '#shared/plugins/installation/plugin-host-version'
import { bundledPluginRootForApp } from '../../plugins/bootstrap/plugin-bundled-bootstrap'
import {
  pluginServiceChordSource,
  setPluginChordSource
} from '../../plugins/commands/plugin-chord-claims'
import { getPluginDesktopFrameServices } from '../../plugins/panels/desktop-actions/plugin-frame-desktop-services'
import { setPluginFrameGuestLogSink } from '../../plugins/panels/guest-isolation/plugin-frame-guest-diagnostics'
import { setPluginHostRendererRequest } from '../../plugins/view/plugin-host-renderer-actions'
import { bindPluginDesktopViews } from '../../plugins/view/plugin-view-desktop-binding'
import { createDesktopPluginPairedRuntimeHosts } from '../../plugins/runtime/plugin-paired-runtime-desktop-hosts'
import { createDesktopPluginWslHosts } from '../../plugins/runtime/plugin-desktop-wsl-hosts'
import { setPluginPairedRuntimeHosts } from '../../plugins/workers/host-api/plugin-paired-runtime-hosts'
import { setPluginWslHosts } from '../../plugins/workers/host-api/plugin-wsl-hosts'
import { setPluginViewForRpc } from '../../runtime/rpc/methods/plugins/plugin-rpc-slots'
import { mainWindow } from '../../window/app-window-registry'
import { mainProcessState } from '../main-process-state'
import { bindDesktopPluginNotices } from './desktop-plugin-notices'
import type { PluginStartupHost } from './main-process-plugins'
import { registerPluginImageProtocol } from './register-plugin-image-protocol'

export const pluginStartupHost: PluginStartupHost = {
  get userDataPath() {
    return app.getPath('userData')
  },
  get hostVersion() {
    return pluginHostVersion(app.getVersion())
  },
  isPackaged: app.isPackaged,
  get bundledPluginRoot() {
    return bundledPluginRootForApp(app)
  },
  get appPath() {
    return app.getAppPath()
  },
  isOnline: () => net.isOnline(),
  setThemeSource: (theme) => {
    nativeTheme.themeSource = theme
  },
  getDesktopFrameServices: getPluginDesktopFrameServices,
  bindShortcutClaims: (plugins) => setPluginChordSource(pluginServiceChordSource(plugins)),
  registerImageHandler: registerPluginImageProtocol,
  openFrameDevTools: async (pluginKey) => {
    const { openPluginFrameGuestDevTools } =
      await import('../../plugins/panels/guest-isolation/plugin-frame-guest-diagnostics')
    return openPluginFrameGuestDevTools(pluginKey)
  },
  loadFrameStorageClear: async () =>
    (await import('../../plugins/panels/guest-isolation/plugin-frame-guest-sessions'))
      .clearPluginFrameStorage,
  bindHostViews: (plugins, runtime, registerRollback) => {
    registerRollback(() => {
      setPluginFrameGuestLogSink(null)
      setPluginHostRendererRequest(null)
      setPluginViewForRpc(null)
      setPluginPairedRuntimeHosts(null)
      setPluginWslHosts(null)
    })
    bindPluginDesktopViews(mainProcessState.isServeMode, plugins, mainWindow, runtime)
    setPluginPairedRuntimeHosts(
      mainProcessState.isServeMode
        ? null
        : createDesktopPluginPairedRuntimeHosts(app.getPath('userData'))
    )
    setPluginWslHosts(
      mainProcessState.isServeMode ? null : createDesktopPluginWslHosts(app.getPath('userData'))
    )
  },
  bindHostNotices: bindDesktopPluginNotices
}
