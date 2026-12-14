import type { StateCreator } from 'zustand'
import type { AppState } from '../../types'
import type { InstalledBrowser } from '../../../../../shared/shell/opening/external-browser-types'

export type InstalledBrowsersSlice = {
  /** Null until the first list arrives; empty on clients that cannot choose a browser. */
  installedBrowsers: InstalledBrowser[] | null
  loadInstalledBrowsers: (options?: { forceRefresh?: boolean }) => Promise<void>
}

let latestRequest = 0
// Reads started before the last applied forced scan return an older list.
let supersededThrough = 0

export const createInstalledBrowsersSlice: StateCreator<
  AppState,
  [],
  [],
  InstalledBrowsersSlice
> = (set, get) => ({
  installedBrowsers: null,

  loadInstalledBrowsers: async (options) => {
    const request = ++latestRequest
    const list = window.api.shell.listBrowsers
    try {
      const browsers = list ? await list(options) : []
      // A forced read is the newest scan, so a non-forced read that started meanwhile cannot drop it.
      const forced = options?.forceRefresh === true
      if (forced || (request === latestRequest && request > supersededThrough)) {
        if (forced) {
          supersededThrough = latestRequest
        }
        set({ installedBrowsers: [...browsers].sort((a, b) => a.name.localeCompare(b.name)) })
      }
    } catch {
      // A failed read must not leave the settings dropdown stuck loading.
      if (request === latestRequest) {
        set({ installedBrowsers: get().installedBrowsers ?? [] })
      }
    }
  }
})
