import { appStoreActions } from '@/store/actions'
import type { PendingSidebarWorktreeReveal } from '@/store/slices/ui/ui-slice-contract-core'
import type { BotsRevealRequest } from './bots-sidebar-reveal-context'

export type LiveBotsRevealRequest = {
  request: BotsRevealRequest
  pending: PendingSidebarWorktreeReveal | null
  sourceKey: string
  revealedDepth: 0 | 1 | 2 | 3
  revealedElement: HTMLElement | null
  glow: boolean
  settled: boolean
  sought: boolean
  frames: number[]
  timers: number[]
}

export function disposeBotsRevealRequest(entry: LiveBotsRevealRequest, keepPending: boolean): void {
  entry.frames.forEach((frame) => window.cancelAnimationFrame(frame))
  entry.timers.forEach((timer) => window.clearTimeout(timer))
  if (!keepPending && entry.pending) {
    appStoreActions.clearPendingRevealWorktreeId(entry.pending)
  }
}
