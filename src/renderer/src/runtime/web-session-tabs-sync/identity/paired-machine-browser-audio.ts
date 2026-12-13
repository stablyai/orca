import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { AppState } from '@/store/types'
import { pairedMachinePages, type PairedMachinePagesState } from './paired-machine-pages'

type BrowserAudioState = PairedMachinePagesState &
  Pick<AppState, 'browserAudiblePageIds' | 'browserAudioMutedTabIds'>

/** A WSL host's page plays on the paired machine that renders it, so only that machine knows its
 *  sound. The machine sends a desktop no rows of its servers' pages, only their sound by page id;
 *  taken only for pages of a WSL host relayed through that same machine. Null when nothing changes. */
export function pairedMachineBrowserAudioPatch(
  state: BrowserAudioState,
  snapshot: RuntimeMobileSessionTabsResult,
  environmentId: string,
  ownerEnvironmentId: string
): Pick<BrowserAudioState, 'browserAudiblePageIds' | 'browserAudioMutedTabIds'> | null {
  const pages = pairedMachinePages(state, snapshot, environmentId, ownerEnvironmentId)
  if (pages.length === 0) {
    return null
  }
  const soundByPageId = snapshot.hostedBrowserSound ?? {}
  let audible = state.browserAudiblePageIds
  let muted = state.browserAudioMutedTabIds
  for (const { workspace, page, remotePageId } of pages) {
    // Absent: silent and unmuted, as a row omits both.
    const sound = Object.hasOwn(soundByPageId, remotePageId)
      ? soundByPageId[remotePageId]
      : undefined
    audible = withFlag(audible, state.browserAudiblePageIds, page.id, sound?.audible === true)
    muted = withFlag(muted, state.browserAudioMutedTabIds, workspace.id, sound?.audioMuted === true)
  }
  return audible === state.browserAudiblePageIds && muted === state.browserAudioMutedTabIds
    ? null
    : { browserAudiblePageIds: audible, browserAudioMutedTabIds: muted }
}

function withFlag(
  record: Record<string, true>,
  original: Record<string, true>,
  id: string,
  on: boolean
): Record<string, true> {
  if (Boolean(record[id]) === on) {
    return record
  }
  const next = record === original ? { ...record } : record
  if (on) {
    next[id] = true
  } else {
    delete next[id]
  }
  return next
}
