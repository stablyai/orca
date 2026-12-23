import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { expect, it } from 'vitest'
import { waitForSystemSshForwardStartup } from './system-ssh-forward-process'

it('keeps UTF-8 characters that stderr chunks split in the startup error', async () => {
  const stderr = new EventEmitter()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: startup only listens for stderr data and the error/exit events.
  const child = Object.assign(new EventEmitter(), { stderr }) as unknown as ChildProcess
  const startup = waitForSystemSshForwardStartup(child, 1)
  for (const byte of Buffer.from('Could not resolve hostname 工作区.example: 未知')) {
    stderr.emit('data', Buffer.from([byte]))
  }
  child.emit('exit', 255)

  await expect(startup).rejects.toThrow(
    'System SSH port forward failed (exit 255): Could not resolve hostname 工作区.example: 未知'
  )
})
