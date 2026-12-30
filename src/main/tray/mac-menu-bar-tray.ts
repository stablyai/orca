import { app, powerMonitor, type NativeImage } from 'electron'
import type {
  MenuBarAction,
  MenuBarImage,
  MenuBarItem,
  MenuBarQACommand,
  MenuBarSnapshot
} from './mac-menu-bar-protocol'
import { MacMenuBarProcess } from './mac-menu-bar-process'

export type TrayMenuItem = MenuBarItem & { click?: () => void }
let retirement: Promise<void> = Promise.resolve()

function encodeImage(image: NativeImage): MenuBarImage[] {
  return [...new Set(image.getScaleFactors())].map((scale) => ({
    scale,
    png: image.toPNG({ scaleFactor: scale }).toString('base64')
  }))
}

export function waitForMacMenuBarRetirement(): Promise<void> {
  return retirement
}

/** Image composition remains in main; only the native item/menu lives in the child. */
export class MacMenuBarTray {
  private readonly owner: MacMenuBarProcess
  private readonly predecessor = retirement
  private started = false
  private destroyed = false
  private image: NativeImage
  private badge: NativeImage | null = null
  private tooltip = ''
  private menu: TrayMenuItem[] = []
  private publishQueued = false
  // An unchanged image is encoded once, however many updates reuse it.
  private encoded: {
    image: NativeImage
    badge: NativeImage | null
    frames: Pick<MenuBarSnapshot, 'images' | 'badge'>
  } | null = null
  private readonly suspend = (): void => this.owner.deadline.suspend()
  private readonly resume = (): void => this.owner.deadline.resume()
  // Liveness is checked only when the user comes back to Orca, never on a timer.
  private readonly probe = (): void => this.owner.probe()

  constructor(
    image: NativeImage,
    callbacks: Pick<
      ConstructorParameters<typeof MacMenuBarProcess>[0],
      'onCreated' | 'onOwnerChange' | 'onUnavailable'
    > = {}
  ) {
    this.image = image
    this.owner = new MacMenuBarProcess({
      qa: process.env.ORCA_E2E_MENU_BAR === '1' && Boolean(process.env.ORCA_E2E_USER_DATA_DIR),
      executable: app.isPackaged ? undefined : process.env.ORCA_DEV_MENU_BAR_EXECUTABLE,
      ...callbacks,
      onAction: (action: MenuBarAction) => this.menu.find((item) => item.id === action)?.click?.()
    })
    powerMonitor.on('suspend', this.suspend)
    powerMonitor.on('resume', this.resume)
    app.on('browser-window-focus', this.probe)
    app.on('did-become-active', this.probe)
    void this.predecessor.then(() => {
      if (this.destroyed) {
        return
      }
      this.started = true
      this.publish()
    })
  }

  setImage(image: NativeImage, badge: NativeImage | null = null): void {
    this.image = image
    this.badge = badge
    this.publish()
  }
  setToolTip(tooltip: string): void {
    this.tooltip = tooltip
    this.publish()
  }
  setMenu(menu: TrayMenuItem[]): void {
    this.menu = menu
    this.publish()
  }
  isDestroyed(): boolean {
    return this.destroyed
  }
  inspectForQA(command: MenuBarQACommand): Promise<unknown> {
    return this.owner.inspectForQA(command)
  }

  destroy(): Promise<void> {
    this.destroyed = true
    powerMonitor.off('suspend', this.suspend)
    powerMonitor.off('resume', this.resume)
    app.off('browser-window-focus', this.probe)
    app.off('did-become-active', this.probe)
    // Rapid off/on must join even a predecessor still awaiting observed exit.
    retirement = Promise.all([this.predecessor, this.owner.destroy()]).then(() => {})
    return retirement
  }

  /** Setters in the same tick (image, tooltip, menu) publish one completed state. */
  private publish(): void {
    if (!this.started || this.destroyed || this.publishQueued) {
      return
    }
    this.publishQueued = true
    queueMicrotask(() => {
      this.publishQueued = false
      if (this.destroyed) {
        return
      }
      this.owner.update({
        menu: this.menu.map(({ click: _click, ...item }) => item),
        build: () => this.snapshot()
      })
    })
  }

  private snapshot(): MenuBarSnapshot {
    const { image, badge } = this
    if (this.encoded?.image !== image || this.encoded.badge !== badge) {
      this.encoded = {
        image,
        badge,
        frames: { images: encodeImage(image), badge: badge && encodeImage(badge) }
      }
    }
    return {
      ...this.encoded.frames,
      template: image.isTemplateImage(),
      tooltip: this.tooltip,
      menu: this.menu.map(({ click: _click, ...item }) => item)
    }
  }
}
