import { vi } from 'vitest'
import {
  botFolderHandoffKeys,
  normalizeBotFolderMirror,
  pendingBotFolderFolds,
  type BotFolderMirror
} from '#shared/bots/folders/bot-folder-mirror'

export function queueFolderWrites() {
  const requests: ((failure?: 'lock' | 'write') => void)[] = []
  vi.stubGlobal('navigator', {
    locks: {
      request: (_key: string, run: () => boolean) =>
        new Promise<boolean>((resolve, reject) => {
          requests.push((failure) => {
            if (failure === 'lock') {
              reject(new Error('Lock unavailable'))
              return
            }
            const storage = localStorage
            if (failure === 'write') {
              vi.stubGlobal('localStorage', {
                getItem: (key: string) => storage.getItem(key),
                setItem: () => {
                  throw new Error('Write unavailable')
                }
              })
            }
            try {
              resolve(run())
            } catch (error) {
              reject(error)
            } finally {
              if (failure === 'write') {
                vi.stubGlobal('localStorage', storage)
              }
            }
          })
        })
    }
  })
  return requests
}

export function observeFolderMirror() {
  let mirror: BotFolderMirror | undefined
  window.api.ui.set = async ({ botSidebarFolders }) => {
    if (botSidebarFolders) {
      mirror = botSidebarFolders
    }
  }
  return {
    handoff: () => botFolderHandoffKeys(mirror),
    pending: () => pendingBotFolderFolds(mirror),
    phone: () =>
      mirror &&
      normalizeBotFolderMirror(mirror).folders.flatMap(({ id, folded }) => (folded ? [id] : []))
  }
}
