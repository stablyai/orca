import { parseRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { AppState } from '@/store/types'

type BrowserAudioState = Pick<
  AppState,
  | 'browserTabsByWorktree'
  | 'browserPagesByWorkspace'
  | 'remoteBrowserPageHandlesByPageId'
  | 'browserAudiblePageIds'
  | 'browserAudioMutedTabIds'
>

/** A WSL host's page plays on the paired machine that renders it, so only that machine knows its
 *  sound. The machine sends a desktop no rows of its servers' pages, only their sound by page id;
 *  taken only for pages of a WSL host relayed through that same machine. Null when nothing changes. */
export function pairedMachineBrowserAudioPatch(
  state: BrowserAudioState,
  snapshot: RuntimeMobileSessionTabsResult,
  environmentId: string,
  ownerEnvironmentId: string
): Pick<BrowserAudioState, 'browserAudiblePageIds' | 'browserAudioMutedTabIds'> | null {
  if (parseRelayedWslHostEnvironmentId(ownerEnvironmentId)?.pairedEnvironmentId !== environmentId) {
    return null
  }
  const soundByPageId = snapshot.hostedBrowserSound ?? {}
  let audible = state.browserAudiblePageIds
  let muted = state.browserAudioMutedTabIds
  for (const workspace of state.browserTabsByWorktree[snapshot.worktree] ?? []) {
    for (const page of state.browserPagesByWorkspace[workspace.id] ?? []) {
      const handle = state.remoteBrowserPageHandlesByPageId[page.id]
      if (handle?.environmentId !== ownerEnvironmentId) {
        continue
      }
      // Absent: silent and unmuted, as a row omits both.
      const sound = Object.hasOwn(soundByPageId, handle.remotePageId)
        ? soundByPageId[handle.remotePageId]
        : undefined
      audible = withFlag(audible, state.browserAudiblePageIds, page.id, sound?.audible === true)
      muted = withFlag(
        muted,
        state.browserAudioMutedTabIds,
        workspace.id,
        sound?.audioMuted === true
      )
    }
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
