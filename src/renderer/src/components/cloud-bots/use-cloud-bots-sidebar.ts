// The Bots section's Orca Cloud reads: the team's cloud bots, the caller's Needs you, and the recent
// runs that say which bots are at work, re-read once a minute while the section shows.
import { useMemo } from 'react'
import type { CloudBotsFailure } from '../../../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'
import { cloudBotSidebarRows, type CloudBotSidebarRow } from './cloud-bots-sidebar-model'
import { useCloudBotsAccess } from './use-cloud-bots-access'
import { useCloudBotsQuery } from './use-cloud-bots-query'

const SIDEBAR_POLL_MS = 60_000
/** Enough recent runs to see every bot that is working now. */
const RECENT_RUNS = 50

export type CloudBotsSidebar =
  | { state: 'off' }
  | { state: 'loading' }
  | { state: 'error'; failure: CloudBotsFailure; reload: () => void }
  | { state: 'ready'; rows: CloudBotSidebarRow[]; needsYou: number }

export function useCloudBotsSidebar(): CloudBotsSidebar {
  const access = useCloudBotsAccess()
  const on = access !== 'off'
  const bots = useCloudBotsQuery('listBots', on ? {} : null, SIDEBAR_POLL_MS)
  const needsYou = useCloudBotsQuery('needsYou', on ? {} : null, SIDEBAR_POLL_MS)
  const runs = useCloudBotsQuery('listRuns', on ? { limit: RECENT_RUNS } : null, SIDEBAR_POLL_MS)
  const botList = bots.state === 'ready' ? bots.value.bots : null
  const items = needsYou.state === 'ready' ? needsYou.value.items : null
  const runList = runs.state === 'ready' ? runs.value.runs : null
  const rows = useMemo(
    () => (botList ? cloudBotSidebarRows(botList, items ?? [], runList ?? []) : null),
    [botList, items, runList]
  )
  if (!on) {
    return { state: 'off' }
  }
  if (bots.state === 'error') {
    return { state: 'error', failure: bots.failure, reload: bots.reload }
  }
  if (!rows) {
    return { state: 'loading' }
  }
  // Needs you and runs only add to the rows: a failed read leaves them unmarked, not broken.
  return { state: 'ready', rows, needsYou: items?.length ?? 0 }
}
