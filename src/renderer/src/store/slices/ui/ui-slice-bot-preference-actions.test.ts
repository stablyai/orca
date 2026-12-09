import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BotSidebarFolderState } from '../../../../../shared/bots/bot-sidebar-folders'
import { useAppStore } from '../..'
import { createUiBotPreferenceActions } from './ui-slice-bot-preference-actions'

const EMPTY_FOLDERS: BotSidebarFolderState = {
  folders: [],
  placements: {},
  groupParents: {}
}

function harness() {
  useAppStore.setState({ botSidebarFolders: EMPTY_FOLDERS })
  const get = useAppStore.getState
  return { actions: createUiBotPreferenceActions(useAppStore.setState, get), get }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('setBotSidebarFolders', () => {
  it('keeps the old folders when the host rejects the write, then retries it', async () => {
    const setWithAck = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(undefined)
    vi.stubGlobal('window', { api: { ui: { set: vi.fn(), setWithAck } } })
    const { actions, get } = harness()
    const next: BotSidebarFolderState = {
      ...EMPTY_FOLDERS,
      folders: [{ id: 'f1', name: 'Work', parentId: null }]
    }

    await expect(actions.setBotSidebarFolders!(() => next)).rejects.toThrow('offline')
    expect(get().botSidebarFolders).toEqual(EMPTY_FOLDERS)

    await actions.setBotSidebarFolders!(() => next)
    expect(get().botSidebarFolders).toEqual(next)
    expect(setWithAck).toHaveBeenCalledTimes(2)
  })

  it('starts each write from the state the previous write acknowledged', async () => {
    let acknowledgeFirst!: () => void
    const setWithAck = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            acknowledgeFirst = resolve
          })
      )
      .mockResolvedValueOnce(undefined)
    vi.stubGlobal('window', { api: { ui: { set: vi.fn(), setWithAck } } })
    const { actions, get } = harness()

    const first = actions.setBotSidebarFolders!((current) => ({
      ...current,
      folders: [{ id: 'f1', name: 'Work', parentId: null }]
    }))
    const second = actions.setBotSidebarFolders!((current) => ({
      ...current,
      folders: [...current.folders, { id: 'f2', name: 'Mobile', parentId: 'f1' }]
    }))
    await Promise.resolve()
    expect(setWithAck).toHaveBeenCalledTimes(1)

    acknowledgeFirst()
    await first
    await second
    expect(setWithAck).toHaveBeenCalledTimes(2)
    expect(get().botSidebarFolders.folders.map(({ id }) => id)).toEqual(['f1', 'f2'])
  })
})
