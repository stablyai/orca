import { app, powerMonitor } from 'electron'

export type EventLoopPowerContext = {
  systemIdleState?: string
  onBatteryPower?: boolean
}

/** Reads idle and battery state only when a stall window is traced; returns null before app ready. */
export function readMainPowerContext(): EventLoopPowerContext | null {
  if (!app.isReady()) {
    return null
  }
  const context: EventLoopPowerContext = {}
  try {
    context.systemIdleState = powerMonitor.getSystemIdleState(60)
  } catch {
    // Headless or unsupported desktop session.
  }
  try {
    context.onBatteryPower = powerMonitor.isOnBatteryPower()
  } catch {
    // Unsupported power source backend.
  }
  return context.systemIdleState === undefined && context.onBatteryPower === undefined
    ? null
    : context
}
