import { useEffect, useState } from 'react'
import { useAppStore } from '@/store'
import { AGENT_HOOK_TARGETS } from '../../../../../../shared/agent-hook-listener/configuration/agent-hook-types'
import { isAgentStatusHooksEnabledForAgent } from '../../../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'

const NONE: readonly string[] = []

/** Agents that still have Orca's hooks although the main switch is saved off. */
export function useLeftoverAgentHooks(
  off: boolean,
  setListOpen: (open: boolean) => void
): readonly string[] {
  const [leftovers, setLeftovers] = useState(NONE)
  useEffect(() => {
    if (!off) {
      return
    }
    let latest = 0
    let shown = 0
    const read = async (): Promise<void> => {
      const ticket = ++latest
      const rows = await window.api.settings
        .getAgentHookRows?.([...AGENT_HOOK_TARGETS])
        .catch(() => null)
      if (!rows || ticket !== latest) {
        return
      }
      const { settings } = useAppStore.getState()
      const present = new Set(rows.flatMap((row) => (row.present ? [row.agent] : [])))
      // Hermes may keep its plugin for Chat while the main switch is off.
      const found = AGENT_HOOK_TARGETS.filter(
        (agent) => present.has(agent) && !isAgentStatusHooksEnabledForAgent(settings, agent)
      )
      if (shown > 0 && found.length === 0) {
        setListOpen(false)
      }
      shown = found.length
      setLeftovers(found)
    }
    // A file fixed by hand matters only while a leftover is on screen.
    const onFocus = (): void => void (shown > 0 && read())
    window.addEventListener('focus', onFocus)
    const unsubscribe = window.api.settings.onAgentHooksChanged?.(() => void read())
    void read()
    return () => {
      latest = -1
      window.removeEventListener('focus', onFocus)
      unsubscribe?.()
      setLeftovers(NONE)
    }
  }, [off, setListOpen])
  // Main sends this only to the window where the main switch was clicked.
  useEffect(
    () =>
      window.api.settings.onAgentHookNotice?.((notice) => {
        if (notice.kind === 'settled' && notice.origin === 'master' && !notice.enabled) {
          setListOpen(notice.failed.length > 0)
        }
      }),
    [setListOpen]
  )
  return leftovers
}
