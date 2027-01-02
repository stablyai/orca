import type { FanoutEventSource } from '../../events/event-listener-fanout'

/** Inject desktop surfaces so the same PTY controller can also serve Node-only hosts. */

/** The part of Electron's WebContents that terminals use, so a host without Electron can supply it too. */
export type PtyWebContents = FanoutEventSource & {
  readonly id: number
  isDestroyed(): boolean
  send(channel: string, ...args: unknown[]): void
}

/** The part of Electron's BrowserWindow that terminals deliver output to. */
export type PtyRendererDelivery = {
  readonly webContents: PtyWebContents
  isDestroyed(): boolean
  isFocused(): boolean
  isVisible(): boolean
  isMinimized(): boolean
}

export type PtyIpcEvent = { readonly sender: PtyWebContents }

/** Match Electron's any[] listener arguments so the real IPC surface remains assignable without casts. */
export type PtyIpcSurface = {
  handle(channel: string, listener: (event: PtyIpcEvent, ...args: any[]) => unknown): void
  on(channel: string, listener: (event: PtyIpcEvent, ...args: any[]) => void): void
  removeHandler(channel: string): void
  removeAllListeners(channel: string): void
}

type PtyPowerSurface = {
  on(event: 'suspend' | 'resume', listener: () => void): void
}

type PtyFullTrustWindowResolver = (
  sender: Pick<PtyWebContents, 'id' | 'isDestroyed'>
) => PtyRendererDelivery | null

export const noopPtyIpcSurface: PtyIpcSurface = {
  handle: () => {},
  on: () => {},
  removeHandler: () => {},
  removeAllListeners: () => {}
}

const noopPtyPowerSurface: PtyPowerSurface = {
  on: () => {}
}

type PtyWindowKeyResolver = (sender: PtyWebContents) => string | null
let currentBackendRun: string | undefined
let currentWindowKeyOfSender: PtyWindowKeyResolver | null = null
let currentIpc: PtyIpcSurface = noopPtyIpcSurface
let currentPower: PtyPowerSurface = noopPtyPowerSurface
let currentResolveFullTrustWindowOfSender: PtyFullTrustWindowResolver | null = null

/** Headless hosts have no renderer; omitted IPC/power surfaces intentionally use no-op registration. */
export function setPtyHostBindings(bindings: {
  ipc?: PtyIpcSurface
  power?: PtyPowerSurface
  windowKeyOfSender?: PtyWindowKeyResolver
  resolveFullTrustWindowOfSender?: PtyFullTrustWindowResolver | null
  /** Names the backend process that answers, so a window can tell its replies from an older one's. */
  backendRun?: string
}): void {
  currentBackendRun = bindings.backendRun
  currentWindowKeyOfSender = bindings.windowKeyOfSender ?? null
  currentIpc = bindings.ipc ?? noopPtyIpcSurface
  currentPower = bindings.power ?? noopPtyPowerSurface
  currentResolveFullTrustWindowOfSender = bindings.resolveFullTrustWindowOfSender ?? null
}

export function getPtyIpc(): PtyIpcSurface {
  return currentIpc
}

export function getPtyPower(): PtyPowerSurface {
  return currentPower
}

export function getPtyHostBindings(): {
  ipc: PtyIpcSurface
  power: PtyPowerSurface
  windowKeyOfSender: PtyWindowKeyResolver | null
  resolveFullTrustWindowOfSender: PtyFullTrustWindowResolver | null
  backendRun: string | undefined
} {
  return {
    backendRun: currentBackendRun,
    ipc: currentIpc,
    windowKeyOfSender: currentWindowKeyOfSender,
    power: currentPower,
    resolveFullTrustWindowOfSender: currentResolveFullTrustWindowOfSender
  }
}
