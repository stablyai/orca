import { app, dialog, ipcMain, webContents, type WebContents } from 'electron'
import { realpath } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { isFullTrustRendererSender } from '../ipc/renderer-requests/main-renderer-sender-trust'
import { sendToAllFullWindows } from '../window/app-window-routing'
import type { JavaRequest, JavaResult } from '../../shared/java-lsp'
import { translateMain } from '../i18n/main-i18n'
import { JavaWorkspace } from './workspace'
import { JavaOwner } from './owner'

export function registerJava(): () => Promise<void> {
  const owner = new JavaOwner('', join(app.getPath('userData'), 'java-index'), (event) => {
    if ('buffer' in event) {
      const [id, buffer] = event.buffer.split(':')
      const target = webContents.fromId(Number(id))
      if (target && isFullTrustRendererSender(target)) {
        target.send('app:java-event', { ...event, buffer })
      }
    } else {
      sendToAllFullWindows('app:java-event', event)
    }
  })
  const workspace = new JavaWorkspace(
    join(app.getPath('userData'), 'java-workspace.txt'),
    owner,
    () => sendToAllFullWindows('app:java-event', { refresh: true })
  )
  const windows = new WeakMap<WebContents, { documents: Map<string, string> }>()
  function track(sender: WebContents) {
    const existing = windows.get(sender)
    if (existing) {
      return existing
    }
    const state = { documents: new Map<string, string>() }
    windows.set(sender, state)
    const release = () => {
      for (const [buffer, file] of state.documents) {
        void owner
          .run({
            method: 'close',
            buffer,
            file,
            text: '',
            version: 0,
            position: { line: 0, character: 0 }
          })
          .catch((error: unknown) => console.warn('Could not release Java document', error))
      }
      // Invalidate requests still waiting for the workspace, even if the same WebContents survives.
      state.documents = new Map()
    }
    sender.once('destroyed', release)
    sender.on('render-process-gone', release)
    sender.on('did-start-navigation', (event) => {
      if (event.isMainFrame && !event.isSameDocument) {
        release()
      }
    })
    return state
  }
  ipcMain.handle('app:java', async (event, req: JavaRequest): Promise<JavaResult> => {
    if (!isFullTrustRendererSender(event.sender) || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('Unauthorized Java request')
    }
    const state = track(event.sender)
    const { documents } = state
    const root = await workspace.status()
    if (documents !== state.documents || event.sender.isDestroyed()) {
      return {}
    }
    if (req.method === 'status') {
      return { root }
    }
    if (req.method === 'choose' || req.method === 'disable') {
      let next = ''
      if (req.method === 'choose') {
        const result = await dialog.showOpenDialog({
          title: translateMain('settings.java.pickerTitle', 'Trust Java project'),
          message: translateMain(
            'settings.java.pickerWarning',
            'Only choose a trusted Java project. Importing Maven or Gradle can run project code.'
          ),
          properties: ['openDirectory']
        })
        if (documents !== state.documents) {
          return {}
        }
        if (result.canceled) {
          return { root: await workspace.status() }
        }
        next = await realpath(result.filePaths[0])
        if (resolve(next, '..') === next || next === app.getPath('home')) {
          throw new Error(
            translateMain('settings.java.directoryError', 'Choose a project directory')
          )
        }
      }
      if (documents !== state.documents) {
        return {}
      }
      return { root: await workspace.select(next) }
    }
    if (
      !('file' in req) ||
      typeof req.file !== 'string' ||
      typeof req.buffer !== 'string' ||
      !/^[a-f0-9-]{36}$/i.test(req.buffer) ||
      !['sync', 'close', 'completion', 'hover', 'signature', 'fixes'].includes(req.method) ||
      !Number.isSafeInteger(req.version) ||
      !Number.isSafeInteger(req.position?.line) ||
      !Number.isSafeInteger(req.position?.character) ||
      req.position.line < 0 ||
      req.position.character < 0 ||
      typeof req.text !== 'string' ||
      req.text.length > 2000000
    ) {
      return {}
    }
    const buffer = `${event.sender.id}:${req.buffer}`
    if (req.method === 'close') {
      if (documents.get(buffer) !== req.file) {
        return {}
      }
      documents.delete(buffer)
    } else {
      documents.set(buffer, req.file)
    }
    return owner.run({ ...req, buffer })
  })
  return () => workspace.stop()
}
