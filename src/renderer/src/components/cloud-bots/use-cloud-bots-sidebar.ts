// The Bots section's Orca Cloud reads: the team's cloud bots, the caller's Needs you, and the recent
// runs that say which bots are at work. The bots and runs are read once a minute only while the
// group is listed and the window shows; Needs you keeps the header dot's one read either way.
import { useMemo, useSyncExternalStore } from 'react'
import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'
import type { CloudBotsFailure } from '../../../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'
import { cloudBotSidebarRows, type CloudBotSidebarRow } from './cloud-bots-sidebar-model'
import { useCloudBotsAccess } from './use-cloud-bots-access'
import { useCloudBotsQuery } from './use-cloud-bots-query'

const SIDEBAR_POLL_MS = 60_000
/** Enough recent runs to see every bot that is working now. */
const RECENT_RUNS = 50

export type CloudBotsSidebar =
  | { state: 'off' }
  | { state: 'folded'; needsYou: number }
  | { state: 'loading' }
  | { state: 'error'; failure: CloudBotsFailure; reload: () => void }
  | { state: 'ready'; rows: CloudBotSidebarRow[]; needsYou: number }

/** `listed`: the Bots section is unfolded, so the group's rows show. */
export function useCloudBotsSidebar(listed: boolean): CloudBotsSidebar {
  const access = useCloudBotsAccess()
  const on = access !== 'off'
  const visible = useSyncExternalStore(
    subscribeWindowParkVisibility,
    getWindowParkVisible,
    getWindowParkVisible
  )
  // Folded or hidden, the rows aren't read; unfolding shows the last answer while it re-reads.
  const rowsShown = on && listed && visible
  const bots = useCloudBotsQuery('listBots', rowsShown ? {} : null, SIDEBAR_POLL_MS)
  const needsYou = useCloudBotsQuery('needsYou', on ? {} : null, SIDEBAR_POLL_MS)
  const runs = useCloudBotsQuery(
    'listRuns',
    rowsShown ? { limit: RECENT_RUNS } : null,
    SIDEBAR_POLL_MS
  )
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
  if (!rowsShown) {
    // The header's dot still reads Needs you.
    return { state: 'folded', needsYou: items?.length ?? 0 }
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
