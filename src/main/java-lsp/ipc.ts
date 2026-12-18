import { app, dialog, ipcMain } from 'electron'
import { readFile, writeFile, realpath } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { isFullTrustRendererSender } from '../ipc/renderer-requests/main-renderer-sender-trust'
import { sendToAllFullWindows } from '../window/app-window-routing'
import type { JavaRequest, JavaResult } from '../../shared/java-lsp'
import { JavaOwner } from './owner'

export function registerJava(): void {
  const config = join(app.getPath('userData'), 'java-workspace.txt')
  let root = ''
  const owner = new JavaOwner(root, join(app.getPath('userData'), 'java-index'), (e) =>
    sendToAllFullWindows('app:java-event', e)
  )
  let quitting = false
  let selection = readFile(config, 'utf8')
    .then(async (saved) => {
      if (!quitting) {
        root = saved
        await owner.select(root)
      }
    })
    .catch((error: unknown) => {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        console.error('Could not load Java workspace settings', error)
      }
    })
  app.once('before-quit', () => {
    quitting = true
    void owner.select('')
  })
  ipcMain.handle('app:java', async (event, req: JavaRequest): Promise<JavaResult> => {
    if (!isFullTrustRendererSender(event.sender) || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('Unauthorized Java request')
    }
    await selection
    if (quitting) {
      return {}
    }
    if (req.method === 'status') {
      return { root }
    }
    if (req.method === 'choose' || req.method === 'disable') {
      let next = ''
      if (req.method === 'choose') {
        const result = await dialog.showOpenDialog({
          title: 'Trust Java project',
          message:
            'Only choose a trusted Java project. Importing Maven or Gradle can run project code.',
          properties: ['openDirectory']
        })
        if (result.canceled) {
          return { root }
        }
        next = await realpath(result.filePaths[0])
        if (resolve(next, '..') === next || next === app.getPath('home')) {
          throw new Error('Choose a project directory')
        }
      }
      const change = selection.then(async () => {
        await writeFile(config, next, { mode: 0o600 })
        if (!quitting) {
          root = next
          await owner.select(next)
          sendToAllFullWindows('app:java-event', { refresh: true })
        }
      })
      selection = change.catch(() => undefined)
      await change
      return { root }
    }
    if (
      !('file' in req) ||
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
    return owner.run(req)
  })
}
