import { useEffect, useMemo } from 'react'
import { AppState } from 'react-native'
import { automationPausedBot } from '../../../src/shared/automations/automation-paused-bot'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { startHostBotRefresh } from '../bots/core/host-bot-refresh'
import { useListedHostBots } from '../bots/core/host-bot-store'
import type { PhoneBot } from '../bots/core/host-bots-operations'
import { botListSource, hostBotsKey, readHostBots } from '../bots/core/host-bots-read'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { POLL_OPTIONS } from './automation-read-tap'
import type { MobileAutomationRow } from './automation-reply-schema'

/** Names the paused bot stopping each automation, by what this connection's host answered. */
export function useRowsWithPausedBots(
  hostId: string,
  client: RpcClient | null,
  rows: MobileAutomationRow[],
  executionHost?: ExecutionHostId
): MobileAutomationRow[] {
  const key = hostBotsKey(hostId, executionHost)
  const anyBot = rows.some((row) => row.automation.bot)
  const source = useMemo(() => (client ? botListSource(client) : undefined), [client])
  const listed = useListedHostBots(client && anyBot ? key : null, source)
  useEffect(() => {
    if (!client || !anyBot) {
      return
    }
    const closed = new AbortController()
    let answered = false
    let latest = 0
    const stop = startHostBotRefresh({
      client,
      appState: AppState,
      // Its own signal keeps a read from joining one sent before the change; an older one never lands.
      refresh: () => {
        const id = ++latest
        const options = { ...(executionHost && POLL_OPTIONS), signal: closed.signal }
        const read = readHostBots(client, key, options, () => id === latest)
        return read.then(({ kind }) => void (answered ||= kind !== 'unreadable'))
      },
      listed: () => answered,
      interest: () => ({ kinds: ['bot'] }),
      eventsFromThisHost: executionHost === undefined
    })
    return () => {
      closed.abort()
      stop()
    }
  }, [client, key, anyBot, executionHost])
  // By value: every bot read makes a new list, and new rows would re-read an open automation's runs.
  const paused = JSON.stringify(
    listed?.flatMap(({ id, name, paused }) => (paused ? [{ id, name, paused }] : [])) ?? []
  )
  return useMemo(() => {
    const bots: Pick<PhoneBot, 'id' | 'name' | 'paused'>[] = JSON.parse(paused)
    return rows.map((row) =>
      row.automation.bot
        ? { ...row, pausedBot: automationPausedBot(row.automation, bots)?.name }
        : row
    )
  }, [rows, paused])
}
