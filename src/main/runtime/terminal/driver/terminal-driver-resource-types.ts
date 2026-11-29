/** A client leaving a PTY, kept briefly so a reconnect finds its snapshot (docs/mobile-presence-lock.md). */
export type PendingSoftLeaver = {
  clientId: string
  timer: ReturnType<typeof setTimeout>
  record: {
    clientId: string
    viewport: { cols: number; rows: number } | null
    wasResizedToPhone: boolean
    previousCols: number | null
    previousRows: number | null
    subscribedAt: number
    lastActedAt: number
  }
}

/** Hears a PTY's inline resized events (docs/mobile-terminal-layout-state-machine.md). */
export type TerminalResizedListener = (event: {
  cols: number
  rows: number
  displayMode: string
  reason: string
  seq?: number
}) => void
