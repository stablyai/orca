import { app, dialog, powerMonitor, webContents } from 'electron'
import {
  LOCAL_EXECUTION_HOST_ID,
  getSettingsFocusedExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  desktopPickResult,
  type DesktopPick
} from '../../../shared/plugins/workers/plugin-host-api-desktop'
import { assertTeamAllowsComputerUse } from '../../computer/computer-team-policy'
import { hasMacOSComputerUseExecutable } from '../../computer/macos-native/macos-native-provider-paths'
import type { Store } from '../../persistence/loading-store/store'
import { hasFullTrustWindow, windowOfSender } from '../../window/app-window-registry'
import { isBackgroundLaunch } from '../../window/activation/foreground-activation-policy'
import { translateMain } from '../../i18n/main-i18n'
import { isPluginFrameIsolationEnabled } from '../panels/guest-isolation/plugin-frame-isolation'
import type { PluginService } from '../plugin-service'
import { pluginApprovedRevision } from '../workers/worker-admission/plugin-resident-worker'
import {
  PluginHostCallError,
  type PluginHostCallScope
} from '../workers/host-api/plugin-host-call-scope'
import type { PluginDesktopCommands } from '../workers/host-api/plugin-host-desktop-bindings'
import { DesktopActivation } from './desktop-activation'
import { PluginDesktopShortcuts } from './plugin-desktop-shortcuts'

type FloatingPanel = { key: string; revision: string; close(): void }

export class DesktopCommands implements PluginDesktopCommands {
  private activation?: DesktopActivation
  private panel?: FloatingPanel
  private readonly shortcuts: PluginDesktopShortcuts
  private readonly stop: () => void
  private disposed = false
  private locked = false

  constructor(
    private readonly service: PluginService,
    private readonly store: Store
  ) {
    this.shortcuts = new PluginDesktopShortcuts(
      service,
      (key, command) => void this.run(key, command)
    )
    this.stop = service.onChanged(({ contentPacksChanged }) => {
      if (contentPacksChanged) {
        this.shortcuts.refresh()
      }
      for (const owner of [this.activation, this.panel]) {
        if (!owner) {
          continue
        }
        const plugin = service.findApprovedPlugin(owner.key, true)
        if (!plugin || pluginApprovedRevision(plugin) !== owner.revision) {
          this.revoke(owner.key)
        }
      }
    })
    app.once('will-quit', this.dispose)
    powerMonitor.on('lock-screen', this.lock)
    powerMonitor.on('unlock-screen', this.unlock)
    powerMonitor.on('suspend', this.reset)
  }

  private local(): boolean {
    if (
      this.locked ||
      this.disposed ||
      process.platform !== 'darwin' ||
      isBackgroundLaunch() ||
      !hasFullTrustWindow()
    ) {
      return false
    }
    const host =
      this.store.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID)?.activeWorkspaceExecutionHostId
    return (
      (!host || host === LOCAL_EXECUTION_HOST_ID) &&
      getSettingsFocusedExecutionHostId(this.store.getSettings()) === LOCAL_EXECUTION_HOST_ID
    )
  }

  async availability() {
    const local = this.local()
    let pick = false
    if (local) {
      try {
        assertTeamAllowsComputerUse()
        pick =
          Number(process.getSystemVersion().split('.')[0]) >= 14 &&
          (await hasMacOSComputerUseExecutable())
      } catch {
        /* Team policy can disable computer use independently of panels. */
      }
    }
    return {
      shortcut: local,
      pick,
      floatingPanel: local && isPluginFrameIsolationEnabled(this.store.getSettings())
    }
  }

  async menu(senderId: number, key: string, command: string): Promise<void> {
    const sender = webContents.fromId(senderId)
    const entry = sender && windowOfSender(sender)
    if (entry?.trust !== 'full' || !entry.window.isFocused() || !this.local()) {
      throw new Error('Desktop commands require a local Mac workspace')
    }
    await this.shortcuts.menu(entry.window, key, command)
  }

  private async run(key: string, command: string): Promise<void> {
    const plugin = this.service.findApprovedPlugin(key)
    if (
      this.activation ||
      !plugin ||
      !this.local() ||
      !plugin.manifest.capabilities.some((c) => c.kind.startsWith('desktop:')) ||
      !plugin.manifest.contributes.commands.some(
        (c) => c.id === command && !c.action && !c.replaces && c.when !== 'workspace'
      )
    ) {
      return
    }
    const grant = new DesktopActivation(key, pluginApprovedRevision(plugin))
    this.activation = grant
    try {
      await this.service.invokeCommand(
        key,
        command,
        { desktopActivation: grant.token },
        Date.now() + 8000
      )
    } catch {
      if (!grant.controller.signal.aborted && this.local()) {
        void dialog.showMessageBox({
          type: 'warning',
          message: translateMain(
            'plugins.desktop.failed',
            'Desktop command failed. Check the plugin and Orca Computer Use permissions.'
          )
        })
      }
    } finally {
      grant.cancel()
      if (this.activation === grant) {
        this.activation = undefined
      }
    }
  }

  private authorize(
    key: string,
    token: string,
    action: 'pick' | 'panel',
    scope: PluginHostCallScope
  ) {
    const grant = this.activation
    const plugin = this.service.findApprovedPlugin(key)
    if (!grant || !plugin || !this.local() || pluginApprovedRevision(plugin) !== grant.revision) {
      throw new PluginHostCallError('not_permitted', 'Requires a local desktop command')
    }
    scope.assertActive()
    grant.consume(key, token, action)
    const signal = AbortSignal.any([
      grant.controller.signal,
      ...(scope.signal ? [scope.signal] : [])
    ])
    const current = (): boolean => {
      const live = this.service.findApprovedPlugin(key)
      return (
        !signal.aborted && this.local() && !!live && pluginApprovedRevision(live) === grant.revision
      )
    }
    return { grant, plugin, signal, current }
  }

  async pick(key: string, token: string, scope: PluginHostCallScope): Promise<DesktopPick> {
    const { grant, plugin, signal, current } = this.authorize(key, token, 'pick', scope)
    if (!(await this.availability()).pick) {
      throw new PluginHostCallError(
        'unavailable',
        'Desktop picking requires Orca Computer Use on macOS 14 or later'
      )
    }
    const { pickDesktopSelection } = await import('../../computer/sidecar-transport/sidecar-client')
    try {
      if (!current()) {
        return { kind: 'cancelled' }
      }
      const raw = await pickDesktopSelection(`${key} · ${plugin.manifest.name}`, signal)
      const result = desktopPickResult.parse(raw)
      if (result.kind === 'cancelled' || !current()) {
        return { kind: 'cancelled' }
      }
      assertTeamAllowsComputerUse()
      scope.assertActive()
      grant.picked()
      return result
    } catch {
      if (signal.aborted) {
        return { kind: 'cancelled' }
      }
      throw new PluginHostCallError(
        'unavailable',
        'Desktop picker unavailable. Check Accessibility and Screen Recording permissions.'
      )
    }
  }

  async showPanel(
    key: string,
    token: string,
    panelId: string,
    scope: PluginHostCallScope
  ): Promise<void> {
    const { grant, plugin, current, signal } = this.authorize(key, token, 'panel', scope)
    if (
      !isPluginFrameIsolationEnabled(this.store.getSettings()) ||
      !plugin.manifest.contributes.panels.some((p) => p.id === panelId && p.ui !== 'components')
    ) {
      throw new PluginHostCallError(
        'unavailable',
        'Requires an isolated HTML panel declared by this plugin'
      )
    }
    const { openFloatingPanel } = await import('./plugin-floating-panel')
    if (!current()) {
      throw new PluginHostCallError('cancelled', 'Desktop command cancelled')
    }
    this.panel?.close()
    const close = await openFloatingPanel(this.service, key, panelId, current, signal)
    if (!current()) {
      close()
      throw new PluginHostCallError('cancelled', 'Desktop command cancelled')
    }
    this.panel = { key, revision: grant.revision, close }
  }

  revoke(key: string): void {
    if (this.activation?.key === key) {
      this.activation.cancel()
      this.activation = undefined
    }
    if (this.panel?.key === key) {
      this.panel.close()
      this.panel = undefined
    }
  }

  private readonly lock = (): void => {
    this.locked = true
    this.reset()
  }
  private readonly unlock = (): void => {
    this.locked = false
  }

  private readonly reset = (): void => {
    if (this.activation) {
      this.revoke(this.activation.key)
    }
    if (this.panel) {
      this.revoke(this.panel.key)
    }
  }

  readonly dispose = (): void => {
    this.disposed = true
    this.stop()
    this.shortcuts.dispose()
    this.reset()
    app.off('will-quit', this.dispose)
    powerMonitor.off('lock-screen', this.lock)
    powerMonitor.off('unlock-screen', this.unlock)
    powerMonitor.off('suspend', this.reset)
  }
}
