import { app, dialog, powerMonitor, webContents } from 'electron'
import type { PluginDesktopContext } from '../../../shared/plugins/view/plugin-view-protocol'
import { DesktopFocus } from './plugin-desktop-focus'
import { reserveSelection } from './plugin-desktop-selection'
import { assertTeamAllowsComputerUse } from '../../computer/computer-team-policy'
import type { Store } from '../../persistence/loading-store/store'
import { focusedFullWindow, windowOfSender } from '../../window/app-window-registry'
import { translateMain } from '../../i18n/main-i18n'
import { isPluginFrameIsolationEnabled } from '../panels/guest-isolation/plugin-frame-isolation'
import type { PluginService } from '../plugin-service'
import { pluginApprovedRevision } from '../workers/worker-admission/plugin-resident-worker'
import {
  PluginHostCallError,
  type PluginHostCallScope
} from '../workers/host-api/plugin-host-call-scope'
import type { PluginDesktopCommands } from '../workers/host-api/plugin-host-desktop-bindings'
import type { ReservedHostCall } from '../workers/host-api/plugin-host-method-bind'
import { PanelLoadFailures } from './panel-load-failures'
import { DesktopActivation } from './desktop-activation'
import { PluginDesktopShortcuts } from './plugin-desktop-shortcuts'
import type { FloatingPanel } from './plugin-floating-panel'

type PanelOwner = { key: string; revision: string; close(): void }

export class DesktopCommands implements PluginDesktopCommands {
  private activation?: DesktopActivation
  private readonly panels = new Set<PanelOwner>()
  private readonly failedLoads = new PanelLoadFailures()
  private readonly shortcuts: PluginDesktopShortcuts
  private readonly stop: () => void
  private readonly focus: DesktopFocus

  constructor(
    private readonly service: PluginService,
    private readonly store: Store
  ) {
    this.focus = new DesktopFocus(store)
    this.shortcuts = new PluginDesktopShortcuts(
      service,
      (key, command) => void this.run(key, command)
    )
    this.stop = service.onChanged(({ contentPacksChanged }) => {
      if (contentPacksChanged) {
        this.shortcuts.refresh()
      }
      for (const owner of [this.activation, ...this.panels, ...this.failedLoads.owners()]) {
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
    powerMonitor.on('suspend', this.suspend)
  }

  availability() {
    return this.focus.availability()
  }

  async menu(senderId: number, key: string, command: string): Promise<void> {
    const sender = webContents.fromId(senderId)
    const entry = sender && windowOfSender(sender)
    const focus = await this.focus.context()
    if (
      !focus ||
      entry?.trust !== 'full' ||
      entry !== focusedFullWindow() ||
      !entry.window.isFocused()
    ) {
      throw new Error('Desktop commands require a local Mac workspace')
    }
    await this.shortcuts.menu(
      entry.window,
      key,
      command,
      async () => (await this.focus.context())?.focusId === focus.focusId
    )
  }

  private async run(key: string, command: string): Promise<void> {
    const plugin = this.service.findApprovedPlugin(key)
    if (this.activation || !plugin) {
      return
    }
    const revision = pluginApprovedRevision(plugin)
    const focus = await this.focus.context()
    const live = this.service.findApprovedPlugin(key)
    if (
      this.activation ||
      !focus ||
      !live ||
      pluginApprovedRevision(live) !== revision ||
      !plugin.manifest.capabilities.some((c) => c.kind.startsWith('desktop:')) ||
      !plugin.manifest.contributes.commands.some(
        (c) => c.id === command && !c.action && !c.replaces && c.when !== 'workspace'
      )
    ) {
      return
    }
    const grant = new DesktopActivation(key, revision, focus.focusId)
    this.activation = grant
    try {
      await this.service.invokeCommand(
        key,
        command,
        { desktopActivation: grant.token },
        Date.now() + 8000
      )
    } catch (error) {
      if (!grant.controller.signal.aborted && this.focus.local()) {
        const timeout = error instanceof Error && 'code' in error && error.code === 'timeout'
        void dialog.showMessageBox({
          type: 'warning',
          message: timeout
            ? translateMain('plugins.desktop.timeout', 'Desktop command timed out. Run it again.')
            : translateMain(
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
    if (
      !grant ||
      !plugin ||
      !this.focus.local() ||
      pluginApprovedRevision(plugin) !== grant.revision
    ) {
      throw new PluginHostCallError('not_permitted', 'Requires a local desktop command')
    }
    scope.assertActive()
    scope.signal?.throwIfAborted()
    grant.consume(key, token, action)
    const signal = AbortSignal.any([
      grant.controller.signal,
      ...(scope.signal ? [scope.signal] : [])
    ])
    const current = (): boolean => {
      const live = this.service.findApprovedPlugin(key)
      return (
        !signal.aborted &&
        this.activation === grant &&
        this.focus.local() &&
        !!live &&
        pluginApprovedRevision(live) === grant.revision &&
        (action !== 'panel' || isPluginFrameIsolationEnabled(this.store.getSettings()))
      )
    }
    const assertCurrent = (): void => {
      if (!current()) {
        throw new PluginHostCallError('cancelled', 'Desktop command cancelled')
      }
      if (action === 'pick') {
        assertTeamAllowsComputerUse()
      }
    }
    const recheck = async (): Promise<PluginDesktopContext> => {
      const focus = current() ? await this.focus.context() : undefined
      scope.assertActive()
      if (!focus || focus.focusId !== grant.focusId) {
        throw new PluginHostCallError('cancelled', 'Desktop command cancelled')
      }
      assertCurrent()
      return focus
    }
    return { grant, plugin, signal, current, recheck, assertCurrent }
  }

  reservePick(key: string, token: string, scope: PluginHostCallScope) {
    const { grant, plugin, signal, recheck, assertCurrent } = this.authorize(
      key,
      token,
      'pick',
      scope
    )
    return reserveSelection(
      `${key} · ${plugin.manifest.name}`,
      grant,
      signal,
      recheck,
      assertCurrent
    )
  }

  reservePanel(
    key: string,
    token: string,
    panelId: string,
    scope: PluginHostCallScope
  ): ReservedHostCall<{ opened: true; instanceId: string }> {
    const { grant, plugin, current, signal, recheck } = this.authorize(key, token, 'panel', scope)
    let panel: FloatingPanel | undefined
    let owner: PanelOwner | undefined
    return {
      execute: async () => {
        if (
          !plugin.manifest.contributes.panels.some((p) => p.id === panelId && p.ui !== 'components')
        ) {
          throw new PluginHostCallError(
            'unavailable',
            'Requires an isolated HTML panel declared by this plugin'
          )
        }
        const { prepareFloatingPanel } = await import('./plugin-floating-panel')
        const { locale } = await recheck()
        panel = await prepareFloatingPanel(
          this.service,
          key,
          panelId,
          current,
          signal,
          locale,
          (loadFailed) => {
            if (owner) {
              this.panels.delete(owner)
              if (loadFailed && panel) {
                this.failedLoads.record(panel.instanceId, key, grant.revision)
              }
            }
          }
        )
        return { opened: true, instanceId: panel.instanceId }
      },
      discard: () => {
        panel?.close()
        if (owner) {
          this.panels.delete(owner)
        }
      },
      release: {
        verify: recheck,
        commit: () => {
          if (!panel) {
            throw new PluginHostCallError('cancelled', 'Panel unavailable')
          }
          owner = { key, revision: grant.revision, close: panel.close }
          this.panels.add(owner)
          panel.present()
        }
      }
    }
  }

  panelLoadFailed(key: string, instanceId: string): boolean {
    const plugin = this.service.findApprovedPlugin(key)
    return !!plugin && this.failedLoads.has(instanceId, key, pluginApprovedRevision(plugin))
  }

  forgetShortcuts(key: string): void {
    this.shortcuts.forget(key)
  }

  revoke(key: string): void {
    this.failedLoads.clear(key)
    if (this.activation?.key === key) {
      this.activation.cancel()
      this.activation = undefined
    }
    for (const panel of this.panels) {
      if (panel.key === key) {
        panel.close()
      }
    }
  }

  private readonly lock = (): void => {
    this.reset(true)
  }
  private readonly unlock = (): void => {
    this.focus.invalidate(false)
  }

  private readonly suspend = (): void => this.reset()

  private reset(locked?: boolean): void {
    this.failedLoads.clear()
    this.focus.invalidate(locked)
    this.activation?.cancel()
    this.activation = undefined
    for (const panel of this.panels) {
      panel.close()
    }
  }

  readonly dispose = (): void => {
    this.stop()
    this.shortcuts.dispose()
    this.reset(true)
    app.off('will-quit', this.dispose)
    powerMonitor.off('lock-screen', this.lock)
    powerMonitor.off('unlock-screen', this.unlock)
    powerMonitor.off('suspend', this.suspend)
  }
}
