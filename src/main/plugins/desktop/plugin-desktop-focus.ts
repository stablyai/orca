import { powerMonitor } from 'electron'
import {
  LOCAL_EXECUTION_HOST_ID,
  getSettingsFocusedExecutionHostId
} from '../../../shared/execution-host/execution-host'
import type { PluginDesktopContext } from '../../../shared/plugins/view/plugin-view-protocol'
import { assertTeamAllowsComputerUse } from '../../computer/computer-team-policy'
import { hasMacOSComputerUseExecutable } from '../../computer/macos-native/macos-native-provider-paths'
import type { Store } from '../../persistence/loading-store/store'
import { focusedFullWindow } from '../../window/app-window-registry'
import { isBackgroundLaunch } from '../../window/activation/foreground-activation-policy'
import { isPluginFrameIsolationEnabled } from '../panels/guest-isolation/plugin-frame-isolation'
import { requestPluginViewFromRenderer } from '../view/plugin-view-renderer-relay'

export class DesktopFocus {
  private generation = 0
  private locked = false

  constructor(private readonly store: Store) {}

  invalidate(locked = this.locked): void {
    this.generation++
    this.locked = locked
  }

  local(): boolean {
    if (this.locked || process.platform !== 'darwin' || isBackgroundLaunch()) {
      return false
    }
    const state = powerMonitor.getSystemIdleState(60)
    return (
      (state === 'active' || state === 'idle') &&
      getSettingsFocusedExecutionHostId(this.store.getSettings()) === LOCAL_EXECUTION_HOST_ID
    )
  }

  async context(): Promise<PluginDesktopContext | undefined> {
    const entry = focusedFullWindow()
    if (!entry || !this.local()) {
      return undefined
    }
    const generation = this.generation
    const reply = await requestPluginViewFromRenderer(
      entry.window.webContents,
      { kind: 'desktop-context' },
      2000
    ).catch(() => null)
    if (
      reply?.ok &&
      generation === this.generation &&
      this.local() &&
      focusedFullWindow() === entry
    ) {
      return reply.desktop
    }
    return undefined
  }

  async availability() {
    const local = !!(await this.context())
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
}
