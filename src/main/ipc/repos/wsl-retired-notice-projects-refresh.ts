// A new project on a drive other than C: is pinned to Windows after its drive lookup settles, which is
// after `addRepo` returned and clients re-read the catalog; the queued notice is the sign to re-read it.
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

type NoticeStore = {
  getSettings: () => Pick<GlobalSettings, 'wslRuntimeRetiredNoticeRepoIds'>
  onSettingsChanged: (listener: (updates: Partial<GlobalSettings>) => void) => () => void
}

let stopRefreshing: (() => void) | null = null

/** Only a newly queued id refetches; an acknowledgement (ids removed) does not. */
export function refreshProjectsWhenRetiredNoticeQueued(
  store: NoticeStore,
  reposChanged: () => void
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
