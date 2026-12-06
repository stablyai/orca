import type { WebContents, WebFrameMain } from 'electron'
import { NATIVE_CHAT_VISUAL_FRAME_NAME_PREFIX } from '../../../shared/native-chat/visuals/native-chat-visual-shell'
import { PLUGIN_PANEL_FRAME_NAME_PREFIX } from '../../../shared/plugins/frames/plugin-frame-bridge'
import { MCP_APP_VIEW_FRAME_NAME_PREFIX } from '../../../shared/mcp-apps/mcp-app-view-document'

type NavigationFrame = Pick<WebFrameMain, 'frameTreeNodeId' | 'isDestroyed' | 'name'> & {
  parent?: NavigationFrame | null
}

/** Host-marked srcdoc classes contain navigation only; registration grants no plugin identity or action authority. */
const HOST_FRAME_KINDS = [
  { kind: 'plugin-panel', namePrefix: PLUGIN_PANEL_FRAME_NAME_PREFIX },
  { kind: 'mcp-app-view', namePrefix: MCP_APP_VIEW_FRAME_NAME_PREFIX },
  { kind: 'chat-visual', namePrefix: NATIVE_CHAT_VISUAL_FRAME_NAME_PREFIX }
] as const

export type HostFrameKind = (typeof HOST_FRAME_KINDS)[number]['kind']

// Why module-level: permission handlers outside this guard ask what a frame was born as.
const hostFrameKinds = new WeakMap<HostFrameIdentity, HostFrameKind>()

/** A frame object as Electron hands it out; identity is the object itself. */
export type HostFrameIdentity = Pick<WebFrameMain, 'frameTreeNodeId'>

/** What a frame was registered as at creation, before its content could rename it. */
export function hostFrameKindOf(frame: HostFrameIdentity): HostFrameKind | null {
  return hostFrameKinds.get(frame) ?? null
}

type RegisteredFrame = {
  kind: HostFrameKind
  initialSrcdocPending: boolean
}

export function hostFrameKindForName(name: string): HostFrameKind | null {
  return HOST_FRAME_KINDS.find((entry) => name.startsWith(entry.namePrefix))?.kind ?? null
}

/** Records host-marked frame identities at browsing-context creation, before their content can
 * mutate window.name. */
export class HostFrameNavigationRegistry {
  private frames = new WeakMap<NavigationFrame, RegisteredFrame>()

  register(frame: NavigationFrame): void {
    // Never grant a child inside an already-registered visual/plugin frame its own initial-srcdoc allowance.
    if (this.hasRegisteredAncestor(frame.parent ?? null)) {
      return
    }
    const kind = hostFrameKindForName(frame.name)
    if (kind) {
      this.frames.set(frame, { kind, initialSrcdocPending: true })
      hostFrameKinds.set(frame, kind)
    }
  }

  private hasRegisteredAncestor(frame: NavigationFrame | null): boolean {
    let current = frame
    // Bounded walk; fail closed past depth 32 or on a thrown frame access.
    for (let depth = 0; current && depth < 32; depth += 1) {
      try {
        if (!current.isDestroyed() && this.frames.has(current)) {
          return true
        }
        current = current.parent ?? null
      } catch {
        return true
      }
    }
    return current !== null
  }

  shouldBlock(
    frame: NavigationFrame | null,
    initiator: NavigationFrame | null,
    destinationUrl: string
  ): boolean {
    // Check ancestors first so a nested frame spoofing the visual/plugin name prefix can never claim an initial-srcdoc pass.
    if (frame && this.hasRegisteredAncestor(frame.parent ?? null)) {
      return true
    }
    const registeredTarget = frame ? this.frames.get(frame) : undefined
    if (registeredTarget && frame && !frame.isDestroyed()) {
      // Registration precedes srcdoc commit; allow its initial document only, then contain all navigation.
      if (registeredTarget.initialSrcdocPending && destinationUrl === 'about:srcdoc') {
        registeredTarget.initialSrcdocPending = false
        return false
      }
      return true
    }
    return this.hasRegisteredAncestor(initiator)
  }

  clear(): void {
    this.frames = new WeakMap()
  }
}

export function registerHostFrameNavigationGuard(webContents: WebContents): void {
  const registry = new HostFrameNavigationRegistry()
  webContents.on('frame-created', (_event, { frame }) => {
    if (frame) {
      registry.register(frame)
    }
  })
  webContents.on('did-start-navigation', (event) => {
    if (!event.isMainFrame && event.url === 'about:srcdoc' && event.frame) {
      // Some Chromium builds expose frame names only at navigation start, still before content parsing.
      registry.register(event.frame)
    }
  })
  webContents.on('will-frame-navigate', (event) => {
    if (registry.shouldBlock(event.frame, event.initiator ?? null, event.url)) {
      event.preventDefault()
    }
  })
  webContents.on('destroyed', () => registry.clear())
}
