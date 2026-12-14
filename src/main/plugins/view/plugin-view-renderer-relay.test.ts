import { EventEmitter } from 'node:events'
import { ipcMain, type WebContents } from 'electron'
import { expect, it, vi } from 'vitest'
import { PLUGIN_VIEW_REPLY_CHANNEL } from '../../../shared/plugins/view/plugin-view-protocol'
import { pluginHostCallRevoked } from '../workers/host-api/plugin-host-call-scope'
import {
  isPluginEditorSaveActive,
  requestPluginViewFromRenderer
} from './plugin-view-renderer-relay'

vi.mock('electron', async () => ({ ipcMain: new (await import('node:events')).EventEmitter() }))

it('binds a pending save to its window and live plugin approval', async () => {
  let id = ''
  let approved = true
  const sender = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    send: (_channel: string, request: { requestId: string }) => {
      id = request.requestId
    }
  }) as unknown as WebContents
  const pending = requestPluginViewFromRenderer(
    sender,
    {
      kind: 'save-file',
      worktreeId: 'wt',
      root: '/repo',
      executionHostId: 'local',
      relativePath: 'task.py'
    },
    10_000,
    {
      assertActive() {
        if (!approved) {
          throw pluginHostCallRevoked()
        }
      }
    }
  )
  expect(isPluginEditorSaveActive(sender, id)).toBe(true)
  const otherWindow = new EventEmitter() as unknown as WebContents
  expect(isPluginEditorSaveActive(otherWindow, id)).toBe(false)
  approved = false
  expect(isPluginEditorSaveActive(sender, id)).toBe(false)
  approved = true
  ipcMain.emit(PLUGIN_VIEW_REPLY_CHANNEL, { sender }, { requestId: id, ok: true })
  await pending
  expect(isPluginEditorSaveActive(sender, id)).toBe(false)
})
