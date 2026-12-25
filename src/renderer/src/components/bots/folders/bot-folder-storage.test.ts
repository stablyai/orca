// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import type { BotFolderMirror } from '../../../../../shared/bots/folders/bot-folder-mirror'
import { readBotFolders, saveFolders, toggleBotFolder } from './bot-folder-storage'

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
})

it('tells main the saved fold again when a new one could not be saved', async () => {
  const folds: unknown[] = []
  vi.stubGlobal('api', {
    ui: {
      set: async ({ botSidebarFolders }: { botSidebarFolders: BotFolderMirror }) =>
        void folds.push(botSidebarFolders.folders.map(({ folded }) => folded))
    }
  })
  vi.stubGlobal('navigator', { locks: { request: async (_: string, run: () => boolean) => run() } })
  await saveFolders((layout) => ({
    ...layout,
    folders: [
      { id: 'f', name: 'Release', icon: { type: 'emoji', emoji: '🚀' }, keys: ['a'], folded: false }
    ]
  }))
  vi.stubGlobal('navigator', { locks: { request: () => Promise.reject(new Error('full')) } })
  toggleBotFolder(readBotFolders()[0])
  await vi.waitFor(() => expect(folds).toEqual([[true], [false]]))
})
