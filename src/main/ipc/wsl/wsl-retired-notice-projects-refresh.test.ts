import { describe, expect, it, vi } from 'vitest'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { refreshProjectsWhenRetiredNoticeQueued } from './wsl-retired-notice-projects-refresh'

vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))

function fakeStore(ids: string[]) {
  const listeners = new Set<(updates: Partial<GlobalSettings>) => void>()
  return {
    getSettings: () => ({ wslRuntimeRetiredNoticeRepoIds: ids }),
    onSettingsChanged: (listener: (updates: Partial<GlobalSettings>) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    emit: (updates: Partial<GlobalSettings>) => listeners.forEach((listener) => listener(updates))
  }
}

describe('re-reading projects when a retired-runtime notice is queued', () => {
  it('re-reads on a newly queued id (a pin after the drive lookup), not on an ack or other setting', () => {
    const store = fakeStore(['old'])
    const reposChanged = vi.fn()
    refreshProjectsWhenRetiredNoticeQueued(store, reposChanged)

    store.emit({ wslRuntimeRetiredNoticeRepoIds: ['old', 'mapped-later'] })
    expect(reposChanged).toHaveBeenCalledTimes(1)
    store.emit({ wslRuntimeRetiredNoticeRepoIds: ['mapped-later'] })
    store.emit({ experimentalWslHosts: true })
    expect(reposChanged).toHaveBeenCalledTimes(1)
  })

  it('a second registration replaces the first instead of doubling the refetch', () => {
    const store = fakeStore([])
    const reposChanged = vi.fn()
    refreshProjectsWhenRetiredNoticeQueued(store, reposChanged)
    refreshProjectsWhenRetiredNoticeQueued(store, reposChanged)
    store.emit({ wslRuntimeRetiredNoticeRepoIds: ['r1'] })
    expect(reposChanged).toHaveBeenCalledTimes(1)
  })
})
