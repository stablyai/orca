import type { IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron'
import type { PtyRendererDelivery } from './session'

/** Inject desktop surfaces so the same PTY controller can also serve Node-only hosts. */

/** Match Electron's any[] listener arguments so the real IPC surface remains assignable without casts. */
export type PtyIpcSurface = {
  handle(channel: string, listener: (event: IpcMainInvokeEvent, ...args: any[]) => unknown): void
  on(channel: string, listener: (event: IpcMainEvent, ...args: any[]) => void): void
  removeHandler(channel: string): void
  removeAllListeners(channel: string): void
}

export type PtyPowerSurface = {
  on(event: 'suspend' | 'resume', listener: () => void): void
}

export type PtyFullTrustWindowResolver = (
  sender: Pick<WebContents, 'id' | 'isDestroyed'>
) => PtyRendererDelivery | null

export const noopPtyIpcSurface: PtyIpcSurface = {
  handle: () => {},
  on: () => {},
  removeHandler: () => {},
  removeAllListeners: () => {}
}

export const noopPtyPowerSurface: PtyPowerSurface = {
  on: () => {}
}

type PtyWindowKeyResolver = (sender: WebContents) => string | null
let currentWindowKeyOfSender: PtyWindowKeyResolver | null = null
let currentIpc: PtyIpcSurface = noopPtyIpcSurface
let currentPower: PtyPowerSurface = noopPtyPowerSurface
let currentResolveFullTrustWindowOfSender: PtyFullTrustWindowResolver | null = null

/** Headless hosts have no renderer; omitted IPC/power surfaces intentionally use no-op registration. */
export function setPtyHostBindings(bindings: {
  ipc?: PtyIpcSurface
  power?: PtyPowerSurface
  windowKeyOfSender?: PtyWindowKeyResolver | null
  resolveFullTrustWindowOfSender?: PtyFullTrustWindowResolver | null
}): void {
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
} {
  return {
    ipc: currentIpc,
    windowKeyOfSender: currentWindowKeyOfSender,
    power: currentPower,
    resolveFullTrustWindowOfSender: currentResolveFullTrustWindowOfSender
  }
}
