import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readSystemBootId } from '../../../system/system-boot'
import { mayAnyDaemonRunSession, mayUnaskedDaemonRunSessions } from './daemon-unlisted-session'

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

  // pid 1 is another user's (EPERM) unless this runs as root or as a container's init.
  const pidOneIsAnotherUsers = ((): boolean => {
    try {
      process.kill(1, 0)
      return false
    } catch (error) {
      return error instanceof Error && 'code' in error && error.code === 'EPERM'
    }
  })()

  it.skipIf(process.platform === 'win32' || !pidOneIsAnotherUsers)(
    "reads a pid naming another user's process as no daemon",
    async () => {
      const dir = runtimeDir({ 'daemon-v5.pid': 1 })
      await expect(mayUnaskedDaemonRunSessions(dir, new Set())).resolves.toBe(false)
      await expect(mayAnyDaemonRunSession('session', dir, [])).resolves.toBe(false)
    }
  )

  it('ignores pid files that name no live process or no older protocol', async () => {
    await expect(mayUnaskedDaemonRunSessions(runtimeDir({}), new Set())).resolves.toBe(false)
    await expect(
      mayUnaskedDaemonRunSessions(runtimeDir({ 'daemon-vx.pid': process.pid }), new Set())
    ).resolves.toBe(false)
  })

  it('reads a pid file naming a process that has exited as no daemon', async () => {
    const exited = spawnSync(process.execPath, ['-e', '']).pid
    await expect(
      mayUnaskedDaemonRunSessions(runtimeDir({ 'daemon-v5.pid': exited }), new Set())
    ).resolves.toBe(false)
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

  it('never probes a record whose pid is not a positive integer, and counts it as possibly running', async () => {
    const kill = vi.spyOn(process, 'kill')
    try {
      for (const pid of [-1, 0, 1.5]) {
        await expect(
          mayUnaskedDaemonRunSessions(runtimeDir({ 'daemon-v5.pid': pid }), new Set())
        ).resolves.toBe(true)
      }
      // Signal 0 to zero or a negative pid targets a process group; its ESRCH proves nothing.
      expect(kill).not.toHaveBeenCalled()
    } finally {
      kill.mockRestore()
    }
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
      expect(kill).not.toHaveBeenCalled()
    } finally {
      kill.mockRestore()
    }
  })

  it('reads a bare record as a pid only when it is plain digits', async () => {
    const exited = spawnSync(process.execPath, ['-e', '']).pid
    const kill = vi.spyOn(process, 'kill')
    try {
      for (const bare of ['1e3', '0x10', `0${exited}`, `${exited}.0`]) {
        await expect(
          mayUnaskedDaemonRunSessions(runtimeDir({ 'daemon-v5.pid': bare }), new Set())
        ).resolves.toBe(true)
      }
      expect(kill).not.toHaveBeenCalled()
      await expect(
        mayUnaskedDaemonRunSessions(runtimeDir({ 'daemon-v5.pid': `${exited}\n` }), new Set())
      ).resolves.toBe(false)
    } finally {
      kill.mockRestore()
    }
  })

  it('ignores a live pid file for the current protocol, which the inventory already asks', async () => {
    await expect(
      mayUnaskedDaemonRunSessions(runtimeDir({ 'daemon-v9999.pid': process.pid }), new Set())
    ).resolves.toBe(false)
  })

  it('treats an unreadable runtime directory as possibly owned', async () => {
    await expect(
      mayUnaskedDaemonRunSessions(join(tmpdir(), 'orca-missing-runtime-dir'), new Set())
    ).resolves.toBe(true)
    await expect(mayUnaskedDaemonRunSessions(null, new Set())).resolves.toBe(true)
  })

  describe('for a pane miss', () => {
    const missPolicy = { missingDirIsEmpty: true, everyProtocol: true } as const

    it('counts a live record of any protocol no adapter asked, the current one included', async () => {
      const dir = runtimeDir({ 'daemon-v9999.pid': process.pid })
      await expect(mayUnaskedDaemonRunSessions(dir, new Set(), missPolicy)).resolves.toBe(true)
      await expect(mayUnaskedDaemonRunSessions(dir, new Set([9999]), missPolicy)).resolves.toBe(
        false
      )
    })

    it('ignores records that are not a canonical daemon pid file', async () => {
      const dir = runtimeDir({ 'pty-host-v1.pid': process.pid, 'daemon-v0.pid': process.pid })
      await expect(mayUnaskedDaemonRunSessions(dir, new Set(), missPolicy)).resolves.toBe(false)
    })

    it('reads a missing runtime directory as no daemon, but not an unreadable one', async () => {
      const missing = join(tmpdir(), 'orca-missing-runtime-dir')
      await expect(mayUnaskedDaemonRunSessions(missing, new Set(), missPolicy)).resolves.toBe(false)
      const notADir = join(runtimeDir({}), 'file')
      writeFileSync(notADir, '')
      await expect(mayUnaskedDaemonRunSessions(notADir, new Set(), missPolicy)).resolves.toBe(true)
    })
  })
})
