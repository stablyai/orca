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

/** A WSL host's page plays on the paired machine that renders it, so only that machine's frame
 *  knows its sound. Its rows are skipped (the host owns them); only these two flags are taken,
 *  and only for pages of a WSL host relayed through that same machine. Null when nothing changes. */
export function pairedMachineBrowserAudioPatch(
  state: BrowserAudioState,
  snapshot: RuntimeMobileSessionTabsResult,
  environmentId: string,
  ownerEnvironmentId: string
): Pick<BrowserAudioState, 'browserAudiblePageIds' | 'browserAudioMutedTabIds'> | null {
  if (parseRelayedWslHostEnvironmentId(ownerEnvironmentId)?.pairedEnvironmentId !== environmentId) {
    return null
  }
  const flagsByPageId = new Map<string, { audible: boolean; muted: boolean }>()
  for (const tab of snapshot.tabs) {
    if (tab.type === 'browser' && tab.browserPageId) {
      flagsByPageId.set(tab.browserPageId, {
        audible: tab.audible === true,
        muted: tab.audioMuted === true
      })
    }
  }
  let audible = state.browserAudiblePageIds
  let muted = state.browserAudioMutedTabIds
  for (const workspace of state.browserTabsByWorktree[snapshot.worktree] ?? []) {
    for (const page of state.browserPagesByWorkspace[workspace.id] ?? []) {
      const handle = state.remoteBrowserPageHandlesByPageId[page.id]
      const flags =
        handle?.environmentId === ownerEnvironmentId
          ? flagsByPageId.get(handle.remotePageId)
          : undefined
      if (flags) {
        audible = withFlag(audible, state.browserAudiblePageIds, page.id, flags.audible)
        muted = withFlag(muted, state.browserAudioMutedTabIds, workspace.id, flags.muted)
      }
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
