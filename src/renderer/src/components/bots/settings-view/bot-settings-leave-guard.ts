// A subpage that must ask before the view leaves it (Back, Escape), such as Soul with a disk conflict open.
import { createContext, useContext, useEffect, useRef } from 'react'

/** Resolves true when the view may leave. `gone` aborts with the subpage, whose question then answers nothing. */
export type BotSettingsLeaveGuard = (gone: AbortSignal) => Promise<boolean>

/** The view's one guard slot: the open subpage registers into it; Back and Escape ask it. */
export type BotSettingsLeaveGuards = {
  register: (guard: BotSettingsLeaveGuard) => () => void
  ask: () => Promise<boolean>
}

export function createBotSettingsLeaveGuards(): BotSettingsLeaveGuards {
  let current: (() => Promise<boolean>) | null = null
  return {
    register: (guard) => {
      const page = new AbortController()
      const ask = async (): Promise<boolean> => (await guard(page.signal)) && !page.signal.aborted
      current = ask
      return () => {
        page.abort()
        if (current === ask) {
          current = null
        }
      }
    },
    ask: () => (current ? current() : Promise.resolve(true))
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
  // For as long as the subpage is open, as answering its question can end what it asks about.
  useEffect(
    () => guards?.register((gone) => latest.current?.(gone) ?? Promise.resolve(true)),
    [guards]
  )
}
