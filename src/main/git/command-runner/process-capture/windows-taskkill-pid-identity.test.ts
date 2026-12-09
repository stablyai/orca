import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { expect, it } from 'vitest'
import {
  isWindowsProcessStartTimeAvailable,
  readWindowsProcessCreationTime
} from '../../../windows/windows-process-table'
import { batchTaskkill } from './windows-taskkill-launch'

// A different creation time stands for the bound pid reused by another process before main reruns the kill.
it.runIf(process.platform === 'win32' && isWindowsProcessStartTimeAvailable())(
  'never reruns a pid-only taskkill from main once its pid names another process',
  async () => {
    const target = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      stdio: 'ignore'
    })
    try {
      await once(target, 'spawn')
      const creationTimeMs = readWindowsProcessCreationTime(target.pid!)
      expect(creationTimeMs).not.toBeNull()

      const ended = await batchTaskkill([target.pid!], false, 5_000, undefined, [
        { pid: target.pid!, creationTimeMs: creationTimeMs! - 1 }
      ])

      expect(ended).toBe(false)
      expect(target.exitCode ?? target.signalCode).toBeNull()
      expect(readWindowsProcessCreationTime(target.pid!)).toBe(creationTimeMs)
    } finally {
      target.kill()
    }
  },
  30_000
)
