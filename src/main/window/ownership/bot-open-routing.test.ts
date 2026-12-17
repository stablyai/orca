import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { expect, it, vi } from 'vitest'
import {
  consumePendingBotOpen,
  resetBotOpenRoutingState,
  routeBotOpenInMain
} from './bot-open-routing'

vi.mock('electron', () => ({ app: {} }))
vi.mock('../app-window-routing', () => ({ ownerOf: () => 'owner' }))
vi.mock('./workspace-selection', () => ({}))
vi.mock('../activation/focus-existing-window', () => ({}))
vi.mock('../app-window-registry', () => ({
  appWindowByKey: () => ({ window: { isDestroyed: () => false, webContents: contents } })
}))
const contents = Object.assign(new EventEmitter(), {
  id: 1,
  isDestroyed: () => false,
  isLoadingMainFrame: () => false
})

it('discards a buffered URL when the owner is destroyed before its first consume', async () => {
  const request = {
    hostId: 'local',
    homeWorkspaceKey: 'folder:home',
    botId: 'bot',
    target: { kind: 'web', url: 'https://example.org/', background: true }
  } as const
  expect(await routeBotOpenInMain(request)).toBe(true)
  contents.emit('destroyed')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: consumption only reads the id and registers a destroyed listener on this EventEmitter.
  expect(consumePendingBotOpen(contents as WebContents)).toBeNull()
  resetBotOpenRoutingState()
})
