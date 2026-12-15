import { EventEmitter } from 'node:events'
import { ipcMain, type WebContents } from 'electron'
import { expect, it, vi } from 'vitest'
import { PLUGIN_VIEW_REPLY_CHANNEL } from '../../../shared/plugins/view/plugin-view-protocol'
import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { prepareCurrentRuntimeRequest } from '../../../shared/remote-runtime/requests/remote-runtime-request-preparation'
import { pluginHostCallRevoked } from '../workers/host-api/plugin-host-call-scope'
import {
  guardPluginEditorSaveDispatch,
  isPluginEditorSaveActive,
  requestPluginViewFromRenderer
} from './plugin-view-renderer-relay'

vi.mock('electron', async () => ({ ipcMain: new (await import('node:events')).EventEmitter() }))

function saveWindow() {
  const ids: string[] = []
  const sender = Object.assign(new EventEmitter(), {
    mainFrame: {},
    isDestroyed: () => false,
    send: (_channel: string, request: { requestId: string }) => {
      ids.push(request.requestId)
    }
  }) as unknown as WebContents
  const save = (assertActive: () => void, signal?: AbortSignal) =>
    requestPluginViewFromRenderer(
      sender,
      {
        kind: 'save-file',
        worktreeId: 'wt',
        root: '/repo',
        executionHostId: 'local',
        relativePath: 'task.py'
      },
      10_000,
      { assertActive, signal }
    )
  const reply = () => {
    for (const requestId of ids) {
      ipcMain.emit(PLUGIN_VIEW_REPLY_CHANNEL, { sender }, { requestId, ok: true })
    }
  }
  return { sender, ids, save, reply }
}

it('binds a pending save to its window and live plugin approval', async () => {
  const { sender, save, ids, reply } = saveWindow()
  let approved = true
  const pending = save(() => {
    if (!approved) {
      throw pluginHostCallRevoked()
    }
  })
  const [id] = ids
  expect(isPluginEditorSaveActive(sender, id)).toBe(true)
  const otherWindow = new EventEmitter() as unknown as WebContents
  expect(isPluginEditorSaveActive(otherWindow, id)).toBe(false)
  approved = false
  expect(isPluginEditorSaveActive(sender, id)).toBe(false)
  approved = true
  reply()
  await pending
  expect(isPluginEditorSaveActive(sender, id)).toBe(false)
})

it.each(['expired', 'past deadline', 'cancelled', 'active'])(
  'checks every plugin save at socket dispatch when one is %s after connection setup',
  async (state) => {
    // A blocked main loop can reach the send before it runs the relay's timeout callback.
    vi.useFakeTimers({
      toFake:
        state === 'past deadline' ? ['performance'] : ['performance', 'setTimeout', 'clearTimeout']
    })
    const { sender, save, ids, reply } = saveWindow()
    const controller = new AbortController()
    const first = save(() => {})
    vi.advanceTimersByTime(2_000)
    const second = save(() => {}, controller.signal)
    const settled = Promise.allSettled([first, second])
    try {
      const guard = guardPluginEditorSaveDispatch({ sender, senderFrame: sender.mainFrame }, ids)
      let sent = false
      const dispatch = prepareCurrentRuntimeRequest({
        connection: pairedRuntimeConnectionFromOffer({
          endpoint: 'ws://127.0.0.1:1234',
          deviceToken: 'test',
          publicKeyB64: 'test'
        }),
        guard,
        current: () => true,
        deadline: performance.now() + 15_000,
        expire: () => {
          throw new Error('Transport timed out')
        },
        consume: () => {
          sent = true
        }
      })
      vi.advanceTimersByTime(state === 'expired' || state === 'past deadline' ? 9_000 : 1_000)
      if (state === 'cancelled') {
        controller.abort()
      }
      await (state === 'active'
        ? expect(dispatch).resolves.toBeUndefined()
        : expect(dispatch).rejects.toMatchObject({ code: 'forbidden' }))
      expect(sent).toBe(state === 'active')
    } finally {
      reply()
      await settled
      vi.useRealTimers()
    }
  }
)
