import { useCallback, useEffect } from 'react'
import { automationPausedBot } from '../../../src/shared/automations/automation-paused-bot'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { useListedHostBots } from '../bots/core/host-bot-store'
import type { PhoneBot } from '../bots/core/host-bots-operations'
import { hostBotsKey, readHostBots } from '../bots/core/host-bots-read'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { MobileAutomationRow } from './automation-reply-schema'
import type { useAutomationCatalog } from './use-automation-catalog'

const NO_BOTS: readonly PhoneBot[] = []

/** Names the paused bot stopping an automation, by its host's bots, read again with each list. */
export function usePausedAutomationBots(
  hostId: string,
  client: RpcClient | null,
  catalog: Pick<ReturnType<typeof useAutomationCatalog>, 'rows' | 'revision'>,
  executionHost?: ExecutionHostId
): (automation: MobileAutomationRow['automation']) => string | undefined {
  const key = hostBotsKey(hostId, executionHost)
  const bots = useListedHostBots(key) ?? NO_BOTS
  const { revision } = catalog
  const anyBot = catalog.rows.some((row) => row.automation.bot)
  useEffect(() => {
    if (client && anyBot) {
      void readHostBots(client, key)
    }
  }, [client, key, anyBot, revision])
  return useCallback((automation) => automationPausedBot(automation, bots)?.name, [bots])
}
