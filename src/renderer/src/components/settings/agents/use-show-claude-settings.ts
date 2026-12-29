import { useEffect } from 'react'
import { isTuiAgentEnabled } from '#shared/agent-launch/catalog/tui-agent-selection'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { localAgentInventoryContextKey } from '@/runtime/hosts/preflight/local-preflight-context-key'
import { appStoreActions } from '@/store/actions'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'

const NATIVE_INVENTORY = localAgentInventoryContextKey(undefined, true)

export function useShowClaudeSettings(settings: GlobalSettings, remote = false): boolean {
  const searching = useAppStoreKey('settingsSearchQuery', (query) => Boolean(query.trim()))
  const check = !remote && !searching && !isTuiAgentEnabled('claude', settings.disabledTuiAgents)
  // Launch menus omit disabled agents, so only the complete inventory can confirm absence.
  const installed = useAppStoreEntry(
    'localDetectedAgentIdsByContext',
    check ? NATIVE_INVENTORY : null
  )
  const missing = check && !installed
  useEffect(() => {
    if (missing) {
      void appStoreActions.ensureAllDetectedAgents(undefined, true)
    }
  }, [missing])
  return !check || !installed || installed.includes('claude')
}
