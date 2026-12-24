import { isActiveManagedAuthBlocked } from '../orca-profiles/cloud-auth/active-team-capabilities'
import { isHostStoppingOrShuttingDown } from '../startup/quit/host-shutdown-state'
import { isAbsolute, resolve } from 'node:path'
import { stat } from 'node:fs/promises'
import { owners, stop, type Owned } from '../editor-debug/script-owners'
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

function requireAccess() {
  if (isActiveManagedAuthBlocked() || isHostStoppingOrShuttingDown()) {
    throw new Error('Script execution is blocked by organization policy or host shutdown.')
  }
}

export function registerScriptDebug(store: Store, ipc: IpcHandleRegistrar) {
  ipc.handle('scriptDebug:start', async ({ sender, senderFrame }, input: unknown) => {
    requireAccess()
    const request = launch.parse(input)
    const previous = owners.get(sender)
    if (previous?.retiring) {
      await stop(previous)
      if (sender.isDestroyed() || !senderFrame || senderFrame !== sender.mainFrame) {
        return
      }
    }
    if (owners.has(sender)) {
      throw new Error('A script is already running in this window')
    }
    function cleanup() {
      if (owners.get(sender) === owned) {
        owners.delete(sender)
      }
      sender.off('did-navigate', retire)
      sender.off('render-process-gone', retire)
      sender.off('destroyed', retire)
    }
    function retire() {
      void stop(owned).catch((error) =>
        console.error('[script-debug] Failed to stop script', error)
      )
    }
    const owned: Owned = { id: request.id, cleanup, retiring: false }
    owners.set(sender, owned)
    sender.once('did-navigate', retire)
    sender.once('render-process-gone', retire)
    sender.once('destroyed', retire)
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
      requireAccess()
      owned.session = startScriptSession({ ...request, file, cwd }, (event) => {
        if (owners.get(sender) === owned && !owned.retiring && !sender.isDestroyed()) {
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
  ipc.handle('scriptDebug:control', async ({ sender }, id: string, value: unknown) => {
    const action = z.enum(['stop', 'continue', 'next', 'in', 'out']).parse(value)
    const owned = owners.get(sender)
    if (!owned || id !== owned.id) {
      return
    }
    if (action === 'stop') {
      await stop(owned)
    } else {
      requireAccess()
      if (!owned.retiring) {
        owned.session?.step(action)
      }
    }
  })
}
