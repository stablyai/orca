// Mirror runtime PTY driver presence from IPC: mobile ownership locks xterm input/resize and shows Take back.

import type { RuntimeTerminalDriverState } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { isRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'

const driverByPtyId = new Map<string, RuntimeTerminalDriverState>()

type DriverChangeEvent = {
  ptyId: string
  driver: RuntimeTerminalDriverState
}
type DriverChangeListener = (event: DriverChangeEvent) => void
const changeListeners = new Set<DriverChangeListener>()

export function onDriverChange(listener: DriverChangeListener): () => void {
  changeListeners.add(listener)
  return () => changeListeners.delete(listener)
}

function notifyChange(event: DriverChangeEvent): void {
  for (const listener of changeListeners) {
    listener(event)
  }
}

export function setDriverForPty(ptyId: string, driver: RuntimeTerminalDriverState): void {
  if (driver.kind === 'idle') {
    driverByPtyId.delete(ptyId)
  } else {
    driverByPtyId.set(ptyId, driver)
  }
  notifyChange({ ptyId, driver })
}

export function replaceDriverPtyId(replacedPtyId: string, ptyId: string): void {
  const replaced = driverByPtyId.get(replacedPtyId)
  if (!replaced) {
    return
  }
  // Preserve conservative locks across handle rotation without retaining every obsolete handle key.
  if (!driverByPtyId.has(ptyId)) {
    setDriverForPty(ptyId, replaced)
  }
  setDriverForPty(replacedPtyId, { kind: 'idle' })
}

export function getDriverForPty(ptyId: string): RuntimeTerminalDriverState {
  return driverByPtyId.get(ptyId) ?? { kind: 'idle' }
}

export function getAllDrivers(): Map<string, RuntimeTerminalDriverState> {
  return new Map(driverByPtyId)
}

export function isPtyLocked(ptyId: string): boolean {
  return driverByPtyId.get(ptyId)?.kind === 'mobile'
}

/** Replaces this device's drivers; `remote:` terminals get theirs from their own transport. */
export function hydrateDrivers(
  drivers: { ptyId: string; driver: RuntimeTerminalDriverState }[]
): void {
  const affectedPtyIds = new Set(
    [...driverByPtyId.keys()].filter((ptyId) => !isRemoteRuntimePtyId(ptyId))
  )
  for (const ptyId of affectedPtyIds) {
    driverByPtyId.delete(ptyId)
  }

  for (const { ptyId, driver } of drivers) {
    affectedPtyIds.add(ptyId)
    if (driver.kind !== 'idle') {
      driverByPtyId.set(ptyId, driver)
    }
  }

  // Notify all affected PTYs after hydration so already-mounted overlays cannot miss active mobile locks.
  for (const ptyId of affectedPtyIds) {
    notifyChange({ ptyId, driver: getDriverForPty(ptyId) })
  }
}
