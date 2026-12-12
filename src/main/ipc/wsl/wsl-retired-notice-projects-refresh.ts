// A new project on a drive other than C: is pinned to Windows after its drive lookup settles, which is
// after `addRepo` returned and windows re-read the catalog; the queued notice is the sign to re-read it.
import { BrowserWindow } from 'electron'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

type NoticeStore = {
  getSettings: () => Pick<GlobalSettings, 'wslRuntimeRetiredNoticeRepoIds'>
  onSettingsChanged: (listener: (updates: Partial<GlobalSettings>) => void) => () => void
}

let stopRefreshing: (() => void) | null = null

function sendReposChanged(): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send('repos:changed')
    }
  }
}

/** Only a newly queued id refetches; an acknowledgement (ids removed) does not. */
export function refreshProjectsWhenRetiredNoticeQueued(
  store: NoticeStore,
  reposChanged: () => void = sendReposChanged
): void {
  stopRefreshing?.()
  let queued = new Set(store.getSettings().wslRuntimeRetiredNoticeRepoIds ?? [])
  stopRefreshing = store.onSettingsChanged((updates) => {
    const ids = updates.wslRuntimeRetiredNoticeRepoIds
    if (!ids) {
      return
    }
    const added = ids.some((id) => !queued.has(id))
    queued = new Set(ids)
    if (added) {
      reposChanged()
    }
  })
}
