import { join } from 'node:path'
import {
  app,
  BaseWindow,
  screen,
  WebContentsView,
  type Point,
  type Rectangle,
  type Size,
  type WebContents
} from 'electron'
import {
  PET_WINDOW_BOB_PX,
  type PetWindowPresentation
} from '../../../shared/pets/pet-window-types'
import { resolveMainBundleDir } from '../../worker-threads/worker-thread-entry-path'
import { isWindowlessLaunch } from '../activation/foreground-activation-policy'
import { desktopRendererHtmlPath } from '../desktop-bundle-paths'
import { installPrivilegedWindowNavigationPolicy } from '../security/privileged-window-navigation'
import {
  defaultPetWindowAnchor,
  petWindowAnchorOf,
  petWindowBounds,
  type PetWindowAnchor
} from './pet-window-placement'

const MAX_CRASHES = 3
const CRASH_WINDOW_MS = 60_000

export type PetWindowOptions = {
  readAnchor: () => PetWindowAnchor | null
  saveAnchor: (anchor: PetWindowAnchor) => void
  /** The page keeps failing; the caller should put the pet back inside Orca. */
  onUnusable: () => void
}

type OpenPetWindow = {
  window: BaseWindow
  view: WebContentsView
  sprite: Size | null
  dragged: boolean
}

/**
 * The pet's own always-on-top window. A BaseWindow, not a BrowserWindow: main treats every
 * BrowserWindow as an app window when it broadcasts, counts open windows or picks one to focus.
 */
export class PetWindow {
  private open: OpenPetWindow | null = null
  private presentation: PetWindowPresentation | null = null
  private anchor: PetWindowAnchor | null = null
  private crashedAt: number[] = []

  constructor(private readonly options: PetWindowOptions) {}

  get current(): PetWindowPresentation | null {
    return this.presentation
  }

  get baseWindow(): BaseWindow | null {
    return this.open?.window ?? null
  }

  owns(sender: WebContents): boolean {
    return this.open?.view.webContents === sender
  }

  show(presentation: PetWindowPresentation): void {
    this.presentation = presentation
    if (this.open) {
      this.open.view.webContents.send('petWindow:presentation', presentation)
    } else {
      this.create()
    }
  }

  close(): void {
    this.presentation = null
    this.crashedAt = []
    this.open?.window.destroy()
  }

  /** The window hugs the sprite, so nothing around the pet blocks clicks to what is behind it. */
  fitToSprite(sprite: Size): void {
    if (!this.open) {
      return
    }
    this.open.sprite = sprite
    this.place()
    if (!isWindowlessLaunch() && !this.open.window.isVisible()) {
      this.open.window.showInactive()
    }
  }

  /** Keeps the grabbed point of the pet under the pointer; reading the pointer here avoids mixed-DPI drift. */
  drag(grabbed: Point): void {
    if (!this.open?.sprite) {
      return
    }
    this.open.dragged = true
    const pointer = screen.getCursorScreenPoint()
    this.anchor = petWindowAnchorOf({
      ...windowSize(this.open.sprite),
      x: pointer.x - grabbed.x,
      y: pointer.y - grabbed.y
    })
    this.place()
  }

  /** Also called after a plain click, which must not replace the anchor with its clamped position. */
  endDrag(): void {
    if (this.open?.sprite && this.open.dragged && this.anchor) {
      this.open.dragged = false
      const { x, y } = this.open.window.getBounds()
      this.anchor = petWindowAnchorOf({ ...windowSize(this.open.sprite), x, y })
      this.options.saveAnchor(this.anchor)
    }
  }

  private readonly place = (): void => {
    if (!this.open?.sprite) {
      return
    }
    const { window, view, sprite } = this.open
    const size = windowSize(sprite)
    this.anchor ??=
      this.options.readAnchor() ?? defaultPetWindowAnchor(screen.getPrimaryDisplay(), size)
    const next = petWindowBounds(this.anchor, size, screen.getAllDisplays())
    if (!sameBounds(window.getBounds(), next)) {
      // Always the full rectangle: moving alone lets Windows resize the window between display scales.
      window.setBounds(next)
    }
    const content = { x: 0, y: 0, ...size }
    if (!sameBounds(view.getBounds(), content)) {
      view.setBounds(content)
    }
  }

  private create(): void {
    const mac = process.platform === 'darwin'
    const window = new BaseWindow({
      title: 'Orca Pet',
      width: 1,
      height: 1,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      // Petting it never takes the keyboard. On X11 this also exempts it from the window manager.
      focusable: false,
      acceptFirstMouse: true,
      alwaysOnTop: true,
      // A non-activating panel is the only macOS window that may float over fullscreen apps.
      ...(mac ? { type: 'panel', hiddenInMissionControl: true } : {})
    })
    window.setAlwaysOnTop(true, 'floating')
    if (mac) {
      // Why skipTransformProcessType: the default turns Orca into a Dock-less accessory app.
      window.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true
      })
    } else if (process.platform === 'linux') {
      window.setVisibleOnAllWorkspaces(true)
    }
    const view = new WebContentsView({
      webPreferences: {
        preload: join(resolveMainBundleDir(__dirname), 'pet-window-preload.js'),
        partition: 'orca-pet-window',
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      }
    })
    view.setBackgroundColor('#00000000')
    window.contentView.addChildView(view)
    const contents = view.webContents
    const open: OpenPetWindow = { window, view, sprite: null, dragged: false }
    this.open = open

    installPrivilegedWindowNavigationPolicy(contents)
    contents.session.setPermissionRequestHandler((_contents, _permission, callback) =>
      callback(false)
    )
    contents.session.setPermissionCheckHandler(() => false)
    contents.on('render-process-gone', () => this.recover(open))

    screen.on('display-added', this.place)
    screen.on('display-removed', this.place)
    screen.on('display-metrics-changed', this.place)
    window.once('closed', () => {
      screen.off('display-added', this.place)
      screen.off('display-removed', this.place)
      screen.off('display-metrics-changed', this.place)
      if (this.open === open) {
        this.open = null
        this.anchor = null
      }
      // Unlike a BrowserWindow, a BaseWindow leaves its page running.
      if (!contents.isDestroyed()) {
        contents.close()
      }
    })

    const loading =
      !app.isPackaged && process.env.ELECTRON_RENDERER_URL
        ? contents.loadURL(`${process.env.ELECTRON_RENDERER_URL}/pet-window.html`)
        : contents.loadFile(desktopRendererHtmlPath('pet-window.html'))
    loading.catch((error: unknown) => {
      if (this.open === open) {
        console.warn('[pet-window] page failed to load', error)
        this.recover(open)
      }
    })
  }

  private recover(open: OpenPetWindow): void {
    if (this.open !== open) {
      return
    }
    open.window.destroy()
    const now = Date.now()
    this.crashedAt = [...this.crashedAt.filter((at) => now - at < CRASH_WINDOW_MS), now]
    if (this.crashedAt.length >= MAX_CRASHES) {
      this.close()
      this.options.onUnusable()
    } else if (this.presentation) {
      this.create()
    }
  }
}

function windowSize(sprite: Size): Size {
  return { width: sprite.width, height: sprite.height + PET_WINDOW_BOB_PX }
}

function sameBounds(a: Rectangle, b: Rectangle): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
}
