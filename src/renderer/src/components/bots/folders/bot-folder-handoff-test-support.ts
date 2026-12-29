import { setImmediate } from 'node:timers/promises'
import { expect, vi } from 'vitest'
import { applyOwnershipSnapshot } from '@/app-shell/window-ownership/arriving-folds'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import {
  botFolderFoldKey,
  botFolderHandoffKeys,
  type BotFolderMirror
} from '#shared/bots/folders/bot-folder-mirror'
import { workspaceIdentityOf, type WindowFolds } from '#shared/window-ownership/window-claims'
import type { FolderLayout } from './bot-sidebar-folders'
import {
  installBotFolderMirror,
  readBotFolderEntryFolded,
  readBotFolders,
  toggleBotFolder,
  unfoldBotFolder
} from './bot-folder-storage'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { receivingBotFolderOrigins, snapshotBotFolderHandoff } from './bot-folder-handoff'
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

export async function saveUnrelatedFolds(
  count: number,
  finish: ReturnType<typeof deferSaves>,
  locate = false
) {
  for (let i = 0; i < count; i++) {
    if (locate) {
      unfoldBotFolder(`local/sibling-${i}`, () => true)
    } else {
      toggleBotFolder(readBotFolders()[1]!)
    }
    await finish()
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

export const foldedFolders: FolderLayout = {
  folders: [
    {
      id: 'source',
      name: 'Source',
      icon: 'Layers',
      keys: [botKey, 'runtime:other/reviewer'],
      folded: true
    },
    { id: 'destination', name: 'Destination', icon: 'Layers', keys: [], folded: true }
  ],
  loose: []
}

export function mainWindow(folded: boolean, mirror: 'current' | 'delayed' | 'failed' = 'current') {
  const folder = { ...foldedFolders.folders[0]!, folded }
  localStorage.setItem(
    BOT_FOLDER_KEY,
    JSON.stringify({ folders: [folder, foldedFolders.folders[1]], loose: [] })
  )
  let persisted = folded ? foldedGroups : ['bot-folder:destination']
  vi.stubGlobal('api', {
    ownership: { windowKey: 'main', windowKind: 'main' },
    ui: {
      set: async ({ botSidebarFolders }: { botSidebarFolders: BotFolderMirror }) => {
        if (mirror === 'failed') {
          throw new Error('mirror unavailable')
        }
        if (mirror === 'current' && botSidebarFolders) {
          persisted = botFolderHandoffKeys(botSidebarFolders)
        }
      }
    }
  })
  let transfer = 0
  const handoff = (): WindowFolds => {
    const botFolderHandoffId = `transfer-${++transfer}`
    snapshotBotFolderHandoff(botFolderHandoffId)
    return {
      collapsedGroups: persisted,
      botChatFolds: {},
      departedWorkspaces: workspaces,
      botFolderHandoffId
    }
  }
  return { folder, handoff, api: window.api }
}

export async function delayedMoveAfterMirrorFailure(laterToggles: number): Promise<WindowFolds> {
  const { api } = mainWindow(true)
  const finish = deferSaves()
  const stop = installBotFolderMirror()
  try {
    await setImmediate()
    vi.stubGlobal('api', {
      ...api,
      ui: {
        set: async () => {
          throw new Error('mirror unavailable')
        }
      }
    })
    unfoldBotFolder('runtime:other/reviewer', () => true)
    await finish()
    expect(readBotFolders()[0]?.folded).toBe(false)
    const moving = captureMove(true)
    vi.stubGlobal('api', api)
    for (let i = 0; i < laterToggles; i++) {
      toggleBotFolder(readBotFolders()[0]!)
      await finish()
    }
    return moving
  } finally {
    stop()
  }
}

export function seedFoldedSiblings(count: number): void {
  const siblings = Array.from({ length: count }, (_, i) => ({
    id: `sibling-${i}`,
    name: `Sibling ${i}`,
    icon: 'Layers',
    keys: [`local/sibling-${i}`],
    folded: true
  }))
  localStorage.setItem(
    BOT_FOLDER_KEY,
    JSON.stringify({ folders: [...foldedFolders.folders, ...siblings], loose: [] })
  )
}

export function publishDeparture(move: WindowFolds): void {
  const { botFolderHandoffId: id, pendingBotFolderFolds: pending } = move
  snapshotBotFolderHandoff(id, new Set(['source']), workspaces, pending)
}
