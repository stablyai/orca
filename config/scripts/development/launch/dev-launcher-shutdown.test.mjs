import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  attachDevLauncherShutdown,
  signalExitCode,
  terminateProcessTree
} from './dev-launcher-shutdown.mjs'

describe('dev-launcher-shutdown', () => {
  it('maps SIGHUP, SIGINT, and SIGTERM to standard shell exit codes', () => {
    expect(signalExitCode('SIGHUP')).toBe(129)
    expect(signalExitCode('SIGINT')).toBe(130)
    expect(signalExitCode('SIGTERM')).toBe(143)
    expect(signalExitCode('SIGKILL')).toBe(1)
  })

  it('forwards SIGHUP to the detached process group and preserves exit code 129', () => {
    const child = Object.assign(new EventEmitter(), { pid: 4242 })
    const aux = { kill: vi.fn() }
    const proc = new EventEmitter()
    const kill = vi.fn()
    const exit = vi.fn()

    const controller = attachDevLauncherShutdown({
      child,
      getAuxChild: () => aux,
      platform: 'darwin',
      kill,
      proc,
      exit
    })

    proc.emit('SIGHUP')
    expect(controller.isShuttingDown()).toBe(true)
    expect(aux.kill).toHaveBeenCalledTimes(1)
    expect(kill).toHaveBeenCalledWith(-4242, 'SIGHUP')

    child.emit('exit', 0, null)
    expect(exit).toHaveBeenCalledWith(129)
    expect(kill).toHaveBeenCalledWith(-4242, 'SIGTERM')
  })

  it('ignores ESRCH when the process group is already gone', () => {
    const kill = vi.fn(() => {
      throw Object.assign(new Error('No such process'), { code: 'ESRCH' })
    })
    expect(() => terminateProcessTree(9999, 'SIGTERM', { platform: 'darwin', kill })).not.toThrow()
  })

  it('uses taskkill /t /f on Windows', () => {
    const unref = vi.fn()
    const spawnImpl = vi.fn(() => ({ unref }))
    terminateProcessTree(1234, 'SIGTERM', { platform: 'win32', spawnImpl })
    expect(spawnImpl).toHaveBeenCalledWith('taskkill', ['/pid', '1234', '/t', '/f'], {
      stdio: 'ignore',
      windowsHide: true
    })
    expect(unref).toHaveBeenCalledTimes(1)
  })

  it.skipIf(process.platform === 'win32')(
    'reaps a real detached process group and grandchild on SIGHUP',
    async () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'orca-dev-sighup-test-'))
      const pidFile = path.join(dir, 'grandchild.pid')
      let grandchildPid = 0
      const childScript = `
        const { spawn } = require('node:child_process')
        const { writeFileSync } = require('node:fs')
        const grandchild = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], { stdio: 'ignore' })
        writeFileSync(${JSON.stringify(pidFile)}, String(grandchild.pid))
        setTimeout(() => {}, 60_000)
      `
      const child = spawn(process.execPath, ['-e', childScript], {
        detached: true,
        stdio: 'ignore'
      })
      const proc = new EventEmitter()
      const exited = new Promise((resolve) => {
        attachDevLauncherShutdown({
          child,
          forceKillAfterMs: 1000,
          proc,
          exit: resolve
        })
      })

      try {
        await vi.waitFor(() => {
          const text = readFileSync(pidFile, 'utf8').trim()
          grandchildPid = Number(text)
          expect(grandchildPid).toBeGreaterThan(1)
        })

        proc.emit('SIGHUP')
        const exitCode = await exited
        expect(exitCode).toBe(129)
        await vi.waitFor(() => {
          expect(() => process.kill(grandchildPid, 0)).toThrow()
        })
      } finally {
        if (grandchildPid > 1) {
          try {
            process.kill(grandchildPid, 'SIGKILL')
          } catch {}
        }
        if (child.pid) {
          try {
            process.kill(-child.pid, 'SIGKILL')
          } catch {}
        }
        rmSync(dir, { recursive: true, force: true })
      }
    },
    15_000
  )
})
