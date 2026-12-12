import { EventEmitter } from 'node:events'
import { ipcMain, type BrowserWindow, type WebContents } from 'electron'
import { expect, it, vi } from 'vitest'
import {
  installNativeUnloadCoordinator,
  recoverInputWithRendererCheckpoint,
  reloadWithRendererCheckpoint,
  settleRendererPreparationBeforeClose
} from './native-unload-coordinator'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return { ipcMain: new EventEmitter() }
})

function documentHost() {
  const replies = new EventEmitter()
  let generation = 0
  let requestId = ''
  const frame = {
    send(channel: string, id: string) {
      if (channel === 'app:prepare-native-unload') {
        requestId = id
      }
    }
  }
  const contents = Object.assign(replies, {
    id: 1,
    mainFrame: frame,
    isDestroyed: () => false,
    isCrashed: () => false,
    reload: () => generation++,
    reloadIgnoringCache: () => generation++
  })
  const window = Object.assign(new EventEmitter(), { webContents: contents })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The host implements every Electron method consumed by the real checkpoint arbiter.
  const nativeWindow = window as unknown as BrowserWindow
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: This is the same contents identity registered with the real checkpoint arbiter above.
  const nativeContents = contents as unknown as WebContents
  installNativeUnloadCoordinator(nativeWindow)
  return {
    contents: nativeContents,
    generation: () => generation,
    reply(ok: boolean) {
      ipcMain.emit(
        'app:native-unload-prepared',
        { sender: contents, senderFrame: frame },
        { requestId, ok }
      )
    },
    unreachable: () => replies.emit('render-process-gone'),
    close: () => window.emit('closed')
  }
}

it('never replaces an uncheckpointed or superseded live document during automatic recovery', async () => {
  for (const outcome of ['failed', 'unreachable', 'superseded', 'saved'] as const) {
    const host = documentHost()
    let current = true
    const recovery = recoverInputWithRendererCheckpoint(host.contents, () => current)
    if (outcome === 'unreachable') {
      host.unreachable()
    } else {
      current = outcome !== 'superseded'
      host.reply(outcome !== 'failed')
    }
    expect(await recovery).toBe(outcome === 'saved')
    expect(host.generation()).toBe(outcome === 'saved' ? 1 : 0)
    host.close()
  }
})

it('lets a close supersede a saved automatic recovery without replacing its document', async () => {
  const host = documentHost()
  const recovery = recoverInputWithRendererCheckpoint(host.contents, () => true)
  const closing = settleRendererPreparationBeforeClose(host.contents)
  host.reply(true)
  await closing
  expect(await recovery).toBe(false)
  expect(host.generation()).toBe(0)
  host.close()
})

it('retains the explicit reload escape when it joins an unreachable automatic checkpoint', async () => {
  const host = documentHost()
  const recovery = recoverInputWithRendererCheckpoint(host.contents, () => false)
  const manual = reloadWithRendererCheckpoint(host.contents, true)
  host.unreachable()
  await manual
  expect(await recovery).toBe(true)
  expect(host.generation()).toBe(1)
  host.close()
})
