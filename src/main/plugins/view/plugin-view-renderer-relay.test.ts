import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import {
  PLUGIN_VIEW_REPLY_CHANNEL,
  PLUGIN_VIEW_REQUEST_CHANNEL,
  type PluginViewRequest
} from '../../../shared/plugins/view/plugin-view-protocol'
import {
  confirmPluginViewRequest,
  requestPluginViewFromRenderer
} from './plugin-view-renderer-relay'

const electron: { ipcMain: EventEmitter | null } = vi.hoisted(() => ({ ipcMain: null }))
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  const ipcMain = new EventEmitter()
  electron.ipcMain = ipcMain
  return { ipcMain }
})

class FakeWebContents extends EventEmitter {
  destroyed = false
  readonly sent: { channel: string; payload: PluginViewRequest }[] = []

  isDestroyed(): boolean {
    return this.destroyed
  }

  send(channel: string, payload: PluginViewRequest): void {
    this.sent.push({ channel, payload })
  }

  asWebContents(): WebContents {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relay only calls isDestroyed, on/removeListener and send on it.
    return this as unknown as WebContents
  }
}

function sentRequest(contents: FakeWebContents): PluginViewRequest {
  const sent = contents.sent[0]
  if (!sent) {
    throw new Error('no view request was sent')
  }
  return sent.payload
}

function answer(contents: FakeWebContents, reply: unknown): void {
  electron.ipcMain?.emit(PLUGIN_VIEW_REPLY_CHANNEL, { sender: contents }, reply)
}

describe('confirmPluginViewRequest', () => {
  it('confirms while main waits, hands the deadline to the renderer, and settles on reply', async () => {
    const contents = new FakeWebContents()
    const pending = requestPluginViewFromRenderer(
      contents.asWebContents(),
      { kind: 'open-bot', botId: 'bot-1' },
      10_000,
      { assertActive: () => {} }
    )
    const request = sentRequest(contents)
    expect(contents.sent[0]?.channel).toBe(PLUGIN_VIEW_REQUEST_CHANNEL)
    expect(request.kind === 'open-bot' ? request.timeoutMs : undefined).toBe(10_000)
    expect(confirmPluginViewRequest(request.requestId)).toEqual({ active: true })

    answer(contents, { requestId: request.requestId, ok: true })
    await expect(pending).resolves.toEqual({ requestId: request.requestId, ok: true })
    expect(confirmPluginViewRequest(request.requestId)).toEqual({
      active: false,
      reason: 'expired'
    })
  })

  it('treats an unknown or timed-out request as expired', async () => {
    expect(confirmPluginViewRequest('missing')).toEqual({ active: false, reason: 'expired' })
    const contents = new FakeWebContents()
    const pending = requestPluginViewFromRenderer(
      contents.asWebContents(),
      { kind: 'end-capture' },
      5
    )
    const request = sentRequest(contents)
    await expect(pending).rejects.toThrow('did not answer in time')
    expect(confirmPluginViewRequest(request.requestId)).toEqual({
      active: false,
      reason: 'expired'
    })
  })

  it('revokes a pending request once the plugin loses approval', async () => {
    const contents = new FakeWebContents()
    let active = true
    const pending = requestPluginViewFromRenderer(
      contents.asWebContents(),
      { kind: 'open-bot', botId: 'bot-1' },
      10_000,
      {
        assertActive: () => {
          if (!active) {
            throw new Error('plugin is no longer enabled')
          }
        }
      }
    )
    const request = sentRequest(contents)
    active = false
    const rejected = expect(pending).rejects.toMatchObject({ code: 'consent_required' })
    expect(confirmPluginViewRequest(request.requestId)).toEqual({
      active: false,
      reason: 'revoked'
    })
    await rejected
  })

  it('hands the deadline and cancellation to a host-scoped workspace open', async () => {
    const contents = new FakeWebContents()
    const controller = new AbortController()
    const pending = requestPluginViewFromRenderer(
      contents.asWebContents(),
      { kind: 'open-workspace', workspaceId: 'wt-1', hostId: 'local' },
      10_000,
      { assertActive: () => {}, signal: controller.signal }
    )
    const request = sentRequest(contents)
    expect(request.kind === 'open-workspace' ? request.timeoutMs : undefined).toBe(10_000)
    const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    controller.abort()
    await rejected
    expect(confirmPluginViewRequest(request.requestId)).toEqual({
      active: false,
      reason: 'expired'
    })
  })

  it('settles at once when the caller cancels the request', async () => {
    const contents = new FakeWebContents()
    const controller = new AbortController()
    const pending = requestPluginViewFromRenderer(
      contents.asWebContents(),
      { kind: 'open-bot', botId: 'bot-1' },
      10_000,
      { assertActive: () => {}, signal: controller.signal }
    )
    const request = sentRequest(contents)
    const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    controller.abort()
    await rejected
    expect(confirmPluginViewRequest(request.requestId)).toEqual({
      active: false,
      reason: 'expired'
    })
  })
})
