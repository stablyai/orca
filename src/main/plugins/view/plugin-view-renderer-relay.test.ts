import { expect, it, vi } from 'vitest'

type Listener = (...args: unknown[]) => void
const ipc = vi.hoisted(() => {
  const listeners = new Map<string, Set<Listener>>()
  return {
    listeners,
    ipcMain: {
      on(event: string, listener: Listener) {
        const set = listeners.get(event) ?? new Set<Listener>()
        set.add(listener)
        listeners.set(event, set)
      },
      removeListener(event: string, listener: Listener) {
        listeners.get(event)?.delete(listener)
      }
    }
  }
})

vi.mock('electron', () => ({ ipcMain: ipc.ipcMain }))

import {
  PLUGIN_VIEW_CANCEL_CHANNEL,
  PLUGIN_VIEW_REQUEST_CHANNEL
} from '../../../shared/plugins/view/plugin-view-protocol'
import { requestPluginViewFromRenderer } from './plugin-view-renderer-relay'

it('cancels the exact renderer request and releases listeners when its signal aborts', async () => {
  const lifecycle = new Map<string, Set<Listener>>()
  const sent: { channel: string; value: { requestId: string } }[] = []
  const webContents = {
    isDestroyed: () => false,
    send: (channel: string, value: { requestId: string }) => void sent.push({ channel, value }),
    on: (event: string, listener: Listener) => {
      const set = lifecycle.get(event) ?? new Set<Listener>()
      set.add(listener)
      lifecycle.set(event, set)
    },
    removeListener: (event: string, listener: Listener) => lifecycle.get(event)?.delete(listener)
  }
  const controller = new AbortController()
  const request = requestPluginViewFromRenderer(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relay reads only this complete WebContents event/send surface.
    webContents as never,
    {
      kind: 'open-wsl-host-workspace',
      workspaceId: 'identity:wt2:runtime%3Awsl%253Aorca-lab:i1',
      wslHosts: [{ environmentId: 'wsl:orca-lab', running: true }]
    },
    15_000,
    controller.signal
  )

  controller.abort(new DOMException('cancelled', 'AbortError'))

  await expect(request).rejects.toMatchObject({ name: 'AbortError' })
  expect(sent.map(({ channel }) => channel)).toEqual([
    PLUGIN_VIEW_REQUEST_CHANNEL,
    PLUGIN_VIEW_CANCEL_CHANNEL
  ])
  expect(sent[1]?.value.requestId).toBe(sent[0]?.value.requestId)
  expect(Array.from(ipc.listeners.values()).every((listeners) => listeners.size === 0)).toBe(true)
  expect(Array.from(lifecycle.values()).every((listeners) => listeners.size === 0)).toBe(true)
})
