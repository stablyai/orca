import { useStore } from 'zustand'
import { createStore } from 'zustand/vanilla'
import type { LiveLaneNotice } from '#shared/live/live-agent-only-lane'
import type { LiveSegment } from '#shared/live/live-session-protocol'

/** `muted` has the capture device closed; `starting` is opening it or loading the model. */
export type LiveCallPhase = 'idle' | 'starting' | 'listening' | 'muted'

export type LiveCallState = {
  phase: LiveCallPhase
  /** The composer the call talks to. */
  scopeKey: string | null
  modelId: string | null
  /** The turn being spoken, not sent yet. */
  segments: readonly LiveSegment[]
  hearing: boolean
  /** Finished turns the chat has not taken yet, oldest first. */
  waiting: readonly string[]
  notice: LiveLaneNotice | null
}

export const IDLE_LIVE_CALL: LiveCallState = {
  phase: 'idle',
  scopeKey: null,
  modelId: null,
  segments: [],
  hearing: false,
  waiting: [],
  notice: null
}

export const liveCallStore = createStore<LiveCallState>(() => IDLE_LIVE_CALL)

export function useLiveCall<T>(select: (state: LiveCallState) => T): T {
  return useStore(liveCallStore, select)
}

export type LiveCallControls = {
  start(scopeKey: string): void
  end(): void
  setMuted(muted: boolean): void
  /** Sends the words heard so far without waiting for the pause. */
  sendNow(): void
}

let controls: LiveCallControls | null = null

/** The mounted controller's; null while Call is switched off. */
export function setLiveCallControls(next: LiveCallControls | null): void {
  controls = next
}

export function liveCallControls(): LiveCallControls | null {
  return controls
}

const visibleStrips = createStore<number>(() => 0)

export function noteLiveCallStripVisible(visible: boolean): void {
  visibleStrips.setState((count) => Math.max(0, count + (visible ? 1 : -1)), true)
}

export function useLiveCallStripVisible(): boolean {
  return useStore(visibleStrips, (count) => count > 0)
}
