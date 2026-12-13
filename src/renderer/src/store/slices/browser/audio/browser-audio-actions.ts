import type { BrowserSlice, BrowserSliceGet, BrowserSliceSet } from '../browser-slice-contract'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/workspace-layout/layout-owner-switch'
import { omitRecordKeys } from '../../worktrees/teardown/record-key-omission'
import { setRemoteBrowserPageAudioMuted } from '../hosts/browser-remote-audio-mute'
import { isBrowserPagePlacedOnThisDesktop } from '../hosts/browser-host-state'

const remoteMuteGenerationByTabId = new Map<string, symbol>()

export function forgetPendingBrowserMute(tabId: string): void {
  remoteMuteGenerationByTabId.delete(tabId)
}

export function createBrowserAudioActions(
  set: BrowserSliceSet,
  get: BrowserSliceGet
): Pick<BrowserSlice, 'setBrowserPageAudible' | 'setBrowserTabAudioMuted'> {
  return {
    setBrowserPageAudible: (pageId, audible) => {
      set((s) => {
        if (audible === Boolean(s.browserAudiblePageIds[pageId])) {
          return s
        }
        return {
          browserAudiblePageIds: audible
            ? { ...s.browserAudiblePageIds, [pageId]: true }
            : omitRecordKeys(s.browserAudiblePageIds, [pageId])
        }
      })
    },

    setBrowserTabAudioMuted: (tabId, muted) => {
      const setMuted = (next: boolean): void =>
        set((s) => {
          if (next === Boolean(s.browserAudioMutedTabIds[tabId])) {
            return s
          }
          return {
            browserAudioMutedTabIds: next
              ? { ...s.browserAudioMutedTabIds, [tabId]: true }
              : omitRecordKeys(s.browserAudioMutedTabIds, [tabId])
          }
        })
      setMuted(muted)
      const state = get()
      const generation = Symbol()
      remoteMuteGenerationByTabId.set(tabId, generation)
      let pending = 0
      // A refusal puts the icon back, unless a newer toggle already superseded this one.
      const isCurrent = (): boolean => remoteMuteGenerationByTabId.get(tabId) === generation
      const rollBack = (): void => {
        if (isCurrent()) {
          setMuted(!muted)
        }
      }
      const releaseIfSettled = (): void => {
        if (pending === 0 && isCurrent()) {
          remoteMuteGenerationByTabId.delete(tabId)
        }
      }
      for (const page of state.browserPagesByWorkspace[tabId] ?? []) {
        const handle = state.remoteBrowserPageHandlesByPageId[page.id]
        if (handle && !isBrowserPagePlacedOnThisDesktop(handle)) {
          // The host's next row confirms the change.
          pending += 1
          void setRemoteBrowserPageAudioMuted(page.worktreeId, handle, muted, isCurrent)
            .then((applied) => {
              if (!applied) {
                rollBack()
              }
            })
            .catch(rollBack)
            .finally(() => {
              pending -= 1
              releaseIfSettled()
            })
          continue
        }
        void window.api.browser.setPageAudioMuted(
          ORCA_LAYOUT_OWNER_IS_MAIN
            ? {
                browserPageId: page.id,
                muted,
                browserTabId: tabId,
                worktreeId: page.worktreeId
              }
            : { browserPageId: page.id, muted }
        )
      }
      releaseIfSettled()
    }
  }
}
