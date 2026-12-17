// A subpage that must ask before the view leaves it (Back, Escape), such as Soul with a disk conflict open.
import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { cancelBotSuggestionsRequest } from '../items/bot-item-open'

/** Resolves true when the view may leave. */
export type BotSettingsLeaveGuard = (destination?: 'suggestions') => Promise<boolean>

type MemoryWrite = <T>(change: () => Promise<T>) => Promise<T>

/** The view's one guard slot: the open subpage registers into it; Back and Escape ask it. */
export type BotSettingsLeaveGuards = {
  register: (guard: BotSettingsLeaveGuard) => () => void
  bindMemoryWrites: (notify: () => void) => MemoryWrite
  clearSuggestionBlocks: () => void
  ask: BotSettingsLeaveGuard
}

export function createBotSettingsLeaveGuards(): BotSettingsLeaveGuards {
  let current: BotSettingsLeaveGuard | null = null
  // A write can outlive its editor when Memory switches to History.
  let writes = new Set<{ notify: () => void }>()
  const guards: BotSettingsLeaveGuards = {
    register: (guard) => {
      current = guard
      return () => {
        if (current === guard) {
          current = null
        }
      }
    },
    bindMemoryWrites: (notify) => {
      const visit = writes
      return async (change) => {
        // Close-time saves can start after the view has already left Memory.
        if (visit !== writes) {
          return change()
        }
        const write = { notify }
        visit.add(write)
        try {
          if (panel?.ask === guards.ask) {
            cancelBotSuggestionsRequest()
          }
          return await change()
        } finally {
          visit.delete(write)
        }
      }
    },
    clearSuggestionBlocks: () => {
      writes = new Set()
    },
    ask: (destination) => {
      const write = writes.values().next().value
      if (destination === 'suggestions' && write) {
        write.notify()
        return Promise.resolve(false)
      }
      return current ? current(destination) : Promise.resolve(true)
    }
  }
  return guards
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

export async function askPanelBeforeOpeningSuggestions(cancel: () => void): Promise<boolean> {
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

export function useBotMemoryWrite(notice: string): MemoryWrite {
  const guards = useContext(BotSettingsLeaveGuardContext)
  const t = useTranslate()
  const write = useRef<MemoryWrite | undefined>(undefined)
  useLayoutEffect(() => {
    write.current = guards?.bindMemoryWrites(() => {
      toast.info(t('settings.bots.memory', 'Memory'), {
        id: notice,
        description: t('settings.bots.saving', 'Saving…')
      })
    })
  })
  return async (change) => (write.current ? write.current(change) : change())
}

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
