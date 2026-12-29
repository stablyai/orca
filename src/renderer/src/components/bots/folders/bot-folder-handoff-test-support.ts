import { setImmediate } from 'node:timers/promises'
import { vi } from 'vitest'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { receivingBotFolderOrigins } from './bot-folder-handoff'
import { BOT_FOLDER_KEY } from './bot-folder-preference'

export function deferSaves(onRequest?: () => void) {
  const queue: { commit: () => boolean; result: PromiseWithResolvers<boolean> }[] = []
  vi.stubGlobal('navigator', {
    locks: {
      request: (_: string, commit: () => boolean) => {
        onRequest?.()
        const result = Promise.withResolvers<boolean>()
        queue.push({ commit, result })
        return result.promise
      }
    }
  })
  return async (fail = false) => {
    const { commit, result } = queue.shift()!
    if (fail) {
      result.reject(new Error('lock unavailable'))
    } else {
      result.resolve(commit())
    }
    await setImmediate()
  }
}

export function notifyHandoff() {
  const key = `${BOT_FOLDER_KEY}.handoff`
  window.dispatchEvent(new StorageEvent('storage', { key, newValue: localStorage.getItem(key) }))
}

export function rejectWrites(keyToFail = `${BOT_FOLDER_KEY}.handoff`, remaining = Infinity) {
  const storage = localStorage
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.getItem(key),
    removeItem: (key: string) => storage.removeItem(key),
    setItem: (key: string, value: string) => {
      if (key === keyToFail && remaining > 0) {
        remaining--
        throw new Error('write failed')
      }
      storage.setItem(key, value)
    }
  })
  return storage
}

export function waitForDeparture(): Promise<void> {
  if (!receivingBotFolderOrigins().length) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    const stop = subscribeAppStoreKeys(['collapsedGroups'], () => {
      if (!receivingBotFolderOrigins().length) {
        stop()
        resolve()
      }
    })
  })
}
