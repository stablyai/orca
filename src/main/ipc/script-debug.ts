import { isAbsolute, resolve } from 'node:path'
import { stat } from 'node:fs/promises'
import { app, type WebContents } from 'electron'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { Store } from '../persistence/loading-store/store'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import { resolveDesktopAuthorizedPath } from './filesystem/access/local-file-access-resolution'
import { startScriptSession } from '../editor-debug/script-session'

const launch = lazyZodSchema(() => {
  const text = z
    .string()
    .max(4096)
    .refine((s) => !s.includes('\0'))
  return z.object({
    id: z.string().uuid(),
    file: text.refine(isAbsolute),
    cwd: text.refine(isAbsolute),
    runtime: z.enum(['node', 'python', 'python3']),
    args: z.array(text).max(128),
    env: z
      .record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,99}$/), text)
      .refine((env) => Object.keys(env).length <= 64),
    breakpoints: z.array(z.number().int().positive().max(10000000)).max(256),
    debug: z.boolean()
  })
})

type Owned = { id: string; session?: ReturnType<typeof startScriptSession> }
export function registerScriptDebug(store: Store, ipc: IpcHandleRegistrar) {
  const owners = new Map<WebContents, Owned>()
  function stop(owner: WebContents) {
    owners.get(owner)?.session?.stop()
    owners.delete(owner)
  }
  app.on('before-quit', () => {
    for (const owner of owners.keys()) {
      stop(owner)
    }
  })
  ipc.handle('scriptDebug:start', async ({ sender }, input: unknown) => {
    const request = launch.parse(input)
    if (owners.has(sender)) {
      throw new Error('A script is already running in this window')
    }
    const owned: Owned = { id: request.id }
    owners.set(sender, owned)
    const cleanup = () => {
      if (owners.get(sender) === owned) {
        stop(sender)
      }
      sender.off('did-navigate', cleanup)
      sender.off('render-process-gone', cleanup)
      sender.off('destroyed', cleanup)
    }
    sender.once('did-navigate', cleanup)
    sender.once('render-process-gone', cleanup)
    sender.once('destroyed', cleanup)
    try {
      const file = await resolveDesktopAuthorizedPath(request.file, store)
      const cwd = await resolveDesktopAuthorizedPath(resolve(request.cwd), store)
      if (
        !(request.runtime === 'node' ? /\.[cm]?js$/i : /\.py$/i).test(file) ||
        !(await stat(file)).isFile() ||
        !(await stat(cwd)).isDirectory()
      ) {
        throw new Error('Invalid script or working directory')
      }
      if (owners.get(sender) !== owned) {
        cleanup()
        return
      }
      owned.session = startScriptSession({ ...request, file, cwd }, (event) => {
        if (owners.get(sender) === owned && !sender.isDestroyed()) {
          if (event.type === 'pause') {
            for (const frame of event.data.stack) {
              if (frame.file === file) {
                frame.file = request.file
              }
            }
          }
          sender.send('scriptDebug:event', request.id, event)
        }
        if (event.type === 'exit') {
          cleanup()
        }
      })
    } catch (error) {
      cleanup()
      throw error
    }
  })
  ipc.handle('scriptDebug:control', ({ sender }, id: string, value: unknown) => {
    const action = z.enum(['stop', 'continue', 'next', 'in', 'out']).parse(value)
    const owned = owners.get(sender)
    if (!owned || id !== owned.id) {
      return
    }
    if (action === 'stop') {
      stop(sender)
    } else {
      owned.session?.step(action)
    }
  })
}
