// A subpage that must ask before the view leaves it (Back, Escape), such as Soul with a disk conflict open.
import { createContext, useContext, useEffect, useRef } from 'react'

/** Resolves true when the view may leave. */
export type BotSettingsLeaveGuard = () => Promise<boolean>

/** The view's one guard slot: the open subpage registers into it; Back and Escape ask it. */
export type BotSettingsLeaveGuards = {
  register: (guard: BotSettingsLeaveGuard) => () => void
  /** The view's own effect: an answer that comes after the view is gone lets nothing leave. */
  mount: () => () => void
  ask: () => Promise<boolean>
}

export function createBotSettingsLeaveGuards(): BotSettingsLeaveGuards {
  let current: BotSettingsLeaveGuard | null = null
  let mounted = false
  return {
    register: (guard) => {
      current = guard
      return () => {
        if (current === guard) {
          current = null
        }
      }
    },
    mount: () => {
      mounted = true
      return () => {
        mounted = false
      }
    },
    // The next view may hold an edit of its own that nobody asked about.
    ask: async () => !current || ((await current()) && mounted)
  }
}

export const BotSettingsLeaveGuardContext = createContext<BotSettingsLeaveGuards | null>(null)

/** Asks `guard` before the view leaves this subpage; null asks nothing. Outside the view, a no-op. */
export function useBotSettingsLeaveGuard(guard: BotSettingsLeaveGuard | null): void {
  const guards = useContext(BotSettingsLeaveGuardContext)
  const latest = useRef(guard)
  useEffect(() => {
    latest.current = guard
  })
  const active = guard !== null
  useEffect(
    () =>
      guards && active
        ? guards.register(() => latest.current?.() ?? Promise.resolve(true))
        : undefined,
    [guards, active]
  )
}
