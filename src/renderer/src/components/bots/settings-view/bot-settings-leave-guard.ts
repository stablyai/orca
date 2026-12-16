// A subpage that must ask before the view leaves it (Back, Escape), such as Soul with a disk conflict open.
import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef } from 'react'
import { toast } from 'sonner'

/** Resolves true when the view may leave. */
export type BotSettingsLeaveGuard = (destination?: 'suggestions') => Promise<boolean>

/** The view's one guard slot: the open subpage registers into it; Back and Escape ask it. */
export type BotSettingsLeaveGuards = {
  register: (guard: BotSettingsLeaveGuard) => () => void
  ask: BotSettingsLeaveGuard
}

export function createBotSettingsLeaveGuards(): BotSettingsLeaveGuards {
  let current: BotSettingsLeaveGuard | null = null
  return {
    register: (guard) => {
      current = guard
      return () => {
        if (current === guard) {
          current = null
        }
      }
    },
    ask: (destination) => (current ? current(destination) : Promise.resolve(true))
  }
}

type PanelGuard = { ask: BotSettingsLeaveGuard; cancel?: () => void }
let panel: PanelGuard | null = null

export function usePanelLeaveGuards(guards: BotSettingsLeaveGuards | null): void {
  useLayoutEffect(() => {
    if (!guards) {
      return
    }
    const owner: PanelGuard = { ask: guards.ask }
    panel = owner
    return () => {
      owner.cancel?.()
      if (panel === owner) {
        panel = null
      }
    }
  }, [guards])
}

export async function askPanelBeforeSwitchingBots(cancel: () => void): Promise<boolean> {
  const source = panel
  if (!source) {
    return true
  }
  source.cancel = cancel
  try {
    return await source.ask('suggestions')
  } finally {
    if (source.cancel === cancel) {
      source.cancel = undefined
    }
  }
}

export function useBotSettingsLeaveNotice(blocked: boolean): string {
  const id = useId()
  useEffect(() => {
    if (blocked) {
      return () => {
        toast.dismiss(id)
      }
    }
    return undefined
  }, [blocked, id])
  return id
}

export const BotSettingsLeaveGuardContext = createContext<BotSettingsLeaveGuards | null>(null)

/** Asks `guard` before the view leaves this subpage; null asks nothing. Outside the view, a no-op. */
export function useBotSettingsLeaveGuard(guard: BotSettingsLeaveGuard | null): void {
  const guards = useContext(BotSettingsLeaveGuardContext)
  const latest = useRef(guard)
  useLayoutEffect(() => {
    latest.current = guard
  })
  const active = guard !== null
  useLayoutEffect(
    () =>
      guards && active
        ? guards.register((destination) => latest.current?.(destination) ?? Promise.resolve(true))
        : undefined,
    [guards, active]
  )
}
