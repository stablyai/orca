// Desktop uses renderer geometry while phones watch passively; phone uses its owner viewport and suppresses desktop fit.
export type TerminalResizeEvent = {
  cols: number
  rows: number
  displayMode: string
  reason: string
  seq?: number
}

export type PtyLayoutTarget =
  | { kind: 'desktop'; cols: number; rows: number }
  | { kind: 'phone'; cols: number; rows: number; ownerClientId: string }
  | { kind: 'remote-desktop'; cols: number; rows: number; ownerSubscriptionKey: string }

// Increment on successful layout changes so clients reject stale transitions.
export type PtyLayoutState = PtyLayoutTarget & {
  seq: number
  appliedAt: number
}

// Only successful changes own a new seq; pty-exited is terminal, resize-failed retryable.
export type ApplyLayoutResult =
  | { ok: true; state: PtyLayoutState }
  | { ok: false; reason: 'pty-exited' | 'resize-failed' }

export type LayoutQueueEntry = {
  running: Promise<ApplyLayoutResult> | null
  pending: {
    target: PtyLayoutTarget
    modeChoice?: symbol
    waiters: ((r: ApplyLayoutResult) => void)[]
  }[]
}

export type PendingRestoreTimer = { timer: ReturnType<typeof setTimeout>; clientId: string }

export type PendingSoftLeaverEntry = {
  reportFocusLost?: () => void
  clientId: string
  timer: ReturnType<typeof setTimeout>
  record: {
    presenceOwner?: AbortSignal
    reportFocusLost?: () => void
    clientId: string
    viewport: { cols: number; rows: number } | null
    wasResizedToPhone: boolean
    previousCols: number | null
    previousRows: number | null
    subscribedAt: number
    lastActedAt: number
  }
}
