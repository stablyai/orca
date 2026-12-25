import { useEffect, useRef, useState, type RefObject } from 'react'
import { useAppStore } from '@/store'
import { AGENT_HOOK_TARGETS } from '../../../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { isAgentStatusHooksEnabledForAgent } from '../../../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'

export type LeftoverAgentHooks = {
  /** Agents that still have Orca's hooks although the main switch is saved off. */
  agents: readonly string[]
  /** What the read found for every agent; null until then and while the switch is on. */
  present: ReadonlyMap<string, boolean | null> | null
}

const NONE: LeftoverAgentHooks = { agents: [], present: null }

/** Reads every agent's hooks on disk while the main switch is saved off. */
export function useLeftoverAgentHooks(
  off: boolean,
  setListOpen: (open: boolean) => void
): LeftoverAgentHooks & {
  /** Waits for the read a change caused, or starts one; null unless the switch is saved off. */
  refresh: RefObject<(() => Promise<void>) | null>
} {
  const refresh = useRef<(() => Promise<void>) | null>(null)
  const [leftovers, setLeftovers] = useState(NONE)
  useEffect(() => {
    if (!off) {
      return
    }
    let latest = 0
    let shown = 0
    let reading: Promise<void> | null = null
    const load = async (): Promise<void> => {
      latest += 1
      const ticket = latest
      const rows = await window.api.settings
        .getAgentHookRows?.([...AGENT_HOOK_TARGETS])
        .catch(() => null)
      if (!rows || ticket !== latest) {
        return
      }
      const { settings } = useAppStore.getState()
      const present = new Map<string, boolean | null>(rows.map((row) => [row.agent, row.present]))
      // Hermes may keep its plugin for Chat while the main switch is off.
      const agents = AGENT_HOOK_TARGETS.filter(
        (agent) => present.get(agent) && !isAgentStatusHooksEnabledForAgent(settings, agent)
      )
      if (shown > 0 && agents.length === 0) {
        setListOpen(false)
      }
      shown = agents.length
      setLeftovers({ agents, present })
    }
    const read = (): void => {
      const next = load().finally(() => {
        reading = reading === next ? null : reading
      })
      reading = next
    }
    refresh.current = async () => {
      if (!reading) {
        read()
      }
      while (reading) {
        await reading
      }
    }
    // A file fixed by hand matters only while a leftover is on screen.
    const onFocus = (): void => void (shown > 0 && read())
    window.addEventListener('focus', onFocus)
    const unsubscribe = window.api.settings.onAgentHooksChanged?.(read)
    read()
    return () => {
      latest = -1
      refresh.current = null
      window.removeEventListener('focus', onFocus)
      unsubscribe?.()
      setLeftovers(NONE)
    }
  }, [off, setListOpen])
  // Main sends this only to the window where the main switch was clicked.
  useEffect(
    () =>
      window.api.settings.onAgentHookNotice?.((notice) => {
        const settledOff =
          notice.kind === 'settled' && notice.origin === 'master' && !notice.enabled
        if (settledOff && notice.failed.length > 0) {
          setListOpen(true)
        }
      }),
    [setListOpen]
  )
  return { ...leftovers, refresh }
}
