import { setImmediate } from 'node:timers/promises'
import { expect, vi } from 'vitest'
import { applyOwnershipSnapshot } from '@/app-shell/window-ownership/arriving-folds'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { botFolderFoldKey } from '#shared/bots/folders/bot-folder-mirror'
import { workspaceIdentityOf, type WindowFolds } from '#shared/window-ownership/window-claims'
import { readBotFolderEntryFolded } from './bot-folder-storage'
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

export const botKey = 'runtime:primary/reviewer'
export const foldedGroups = [botFolderFoldKey('source'), botFolderFoldKey('destination')]

export const claims = (['runtime:primary', 'runtime:other'] as const).map((hostId) => ({
  kind: 'bot' as const,
  hostId,
  botId: 'reviewer',
  homeWorkspaceKey: 'folder:home'
}))

export const workspaces = claims.map(({ hostId, homeWorkspaceKey }) =>
  workspaceIdentityOf(hostId, homeWorkspaceKey)
)

export function arrive(
  folds: WindowFolds,
  target: 'new' | 'empty' | 'partial',
  here = foldedGroups
) {
  const windowKey = 'target'
  const owners = workspaces.map((workspace) => [workspace, windowKey])
  vi.stubGlobal('api', {
    ownership: { windowKey, windowKind: 'bot' },
    ui: { set: async () => {} }
  })
  useAppStore.setState({
    collapsedGroups: new Set(target === 'new' ? folds.collapsedGroups : here)
  })
  setWindowOwnershipSnapshot(
    {
      claims: target === 'partial' ? [{ windowKey, claims: claims.slice(1) }] : [],
      ownerByWorkspace: target === 'partial' ? Object.fromEntries(owners.slice(1)) : {}
    },
    { hydrated: target !== 'new' }
  )
  const snapshot = { claims: [{ windowKey, claims }], ownerByWorkspace: Object.fromEntries(owners) }
  applyOwnershipSnapshot({ ...snapshot, foldsByWindow: { main: folds } })
  applyOwnershipSnapshot(snapshot)
  expect(useAppStore.getState().collapsedGroups.has('bot-folder:destination')).toBe(true)
  return readBotFolderEntryFolded(botKey, 'source')
}

export function captureMove(saved: boolean, pending?: boolean): WindowFolds {
  return {
    collapsedGroups: (pending ?? saved) ? foldedGroups : ['bot-folder:destination'],
    botChatFolds: {},
    botFolderHandoffId: `session:1:${performance.timeOrigin + performance.now()}`,
    savedBotFolderFolds: pending === undefined ? undefined : [['source', saved]],
    pendingBotFolderFolds: pending === undefined ? [] : [['source', pending]]
  }
}
