import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readSystemBootId } from '../../../system/system-boot'
import { mayUnaskedDaemonRunSessions } from './daemon-unlisted-session'

describe('daemons outside the inventory', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })
  function runtimeDir(pidFiles: Record<string, number | string>): string {
    const dir = mkdtempSync(join(tmpdir(), 'orca-unasked-daemon-'))
    dirs.push(dir)
    for (const [name, pid] of Object.entries(pidFiles)) {
      writeFileSync(join(dir, name), typeof pid === 'string' ? pid : JSON.stringify({ pid }))
    }
    return dir
  }

  it('counts an older daemon that is still alive and no adapter asked', async () => {
    const dir = runtimeDir({ 'daemon-v5.pid': process.pid })
    await expect(mayUnaskedDaemonRunSessions(dir, new Set())).resolves.toBe(true)
    await expect(mayUnaskedDaemonRunSessions(dir, new Set([5]))).resolves.toBe(false)
  })

  it('reads a daemon recorded in another boot as gone even when a process reuses its pid', async () => {
    const thisBoot = await readSystemBootId()
    expect(thisBoot).not.toBeNull()
    const recorded = (bootId?: string): string => JSON.stringify({ pid: process.pid, bootId })
    await expect(
      mayUnaskedDaemonRunSessions(
        runtimeDir({ 'daemon-v5.pid': recorded('another-boot') }),
        new Set()
      )
    ).resolves.toBe(false)
    // This boot's id, an empty id, or none keeps probing the live pid.
    for (const bootId of [thisBoot!, '', undefined]) {
      await expect(
        mayUnaskedDaemonRunSessions(runtimeDir({ 'daemon-v5.pid': recorded(bootId) }), new Set())
      ).resolves.toBe(true)
    }
  })

  it('treats an unparsable or unreadable pid file as a daemon that may still run', async () => {
    await expect(
      mayUnaskedDaemonRunSessions(runtimeDir({ 'daemon-v5.pid': 'not a pid record' }), new Set())
    ).resolves.toBe(true)
    const dir = runtimeDir({})
    // A directory where the pid file should be: reading it fails with EISDIR, not ENOENT.
    mkdirSync(join(dir, 'daemon-v5.pid'))
    await expect(mayUnaskedDaemonRunSessions(dir, new Set())).resolves.toBe(true)
  })

  it('never lets a torn record name a process by its integer prefix', async () => {
    const exited = spawnSync(process.execPath, ['-e', '']).pid
    const kill = vi.spyOn(process, 'kill')
    try {
      for (const torn of [`{"pid": ${exited}.5`, `{"pid": ${exited}e3,`, `{"pid": ${exited}`]) {
        await expect(
          mayUnaskedDaemonRunSessions(runtimeDir({ 'daemon-v5.pid': torn }), new Set())
        ).resolves.toBe(true)
      }
      // Other test files share this process and may probe their own pids.
      expect(kill).not.toHaveBeenCalledWith(exited, expect.anything())
    } finally {
      kill.mockRestore()
    }
  })
})
