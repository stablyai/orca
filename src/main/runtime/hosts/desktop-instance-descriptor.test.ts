import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DESKTOP_INSTANCE_DESCRIPTOR_FILENAME,
  parseLinuxProcStatStartTicks,
  publishDesktopInstanceDescriptor,
  readDesktopInstanceDescriptor
} from './desktop-instance-descriptor'
import { OrcaRuntimeService } from '../orca-runtime'

describe('desktop-instance-descriptor', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()
      if (dir) rmSync(dir, { recursive: true, force: true })
    }
  })

  it('parses Linux /proc/self/stat starttime even when comm contains spaces and parentheses', () => {
    const sample =
      '12345 (orca (ide) helper) S 1 12345 12345 0 -1 4194304 100 0 0 0 10 2 0 0 20 0 1 0 987654321 10000 50 18446744073709551615'
    expect(parseLinuxProcStatStartTicks(sample)).toBe('987654321')

    // Negative controls: malformed or truncated stat returns null rather than guessing.
    expect(parseLinuxProcStatStartTicks('12345 (orca')).toBeNull()
    expect(parseLinuxProcStatStartTicks('12345 (orca) S 1 2 3')).toBeNull()
    expect(parseLinuxProcStatStartTicks('12345 (orca) S 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 notanumber')).toBeNull()
  })

  it('tracks restart lineage across descriptor publications and resets cleanly on corrupt files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-desktop-inst-'))
    tempDirs.push(dir)

    const first = publishDesktopInstanceDescriptor(dir, {
      runtimeId: 'rt-1',
      startedAt: 1000,
      pid: 101,
      uid: 1000,
      processStartTimeTicks: '111'
    })
    expect(first.restarted).toBe(false)
    expect(first.previousRuntimeId).toBeNull()
    expect(readDesktopInstanceDescriptor(dir)?.runtimeId).toBe('rt-1')
    if (process.platform !== 'win32') {
      const mode = statSync(join(dir, DESKTOP_INSTANCE_DESCRIPTOR_FILENAME)).mode & 0o777
      expect(mode).toBe(0o600)
    }

    const second = publishDesktopInstanceDescriptor(dir, {
      runtimeId: 'rt-2',
      startedAt: 2000,
      pid: 202,
      uid: 1000,
      processStartTimeTicks: '222'
    })
    expect(second.restarted).toBe(true)
    expect(second.previousRuntimeId).toBe('rt-1')

    // Negative control: corrupt descriptor on disk does not throw and starts fresh lineage.
    writeFileSync(join(dir, DESKTOP_INSTANCE_DESCRIPTOR_FILENAME), '{broken-json', 'utf8')
    expect(readDesktopInstanceDescriptor(dir)).toBeNull()
    const recovered = publishDesktopInstanceDescriptor(dir, {
      runtimeId: 'rt-3',
      startedAt: 3000,
      pid: 303,
      uid: 1000,
      processStartTimeTicks: '333'
    })
    expect(recovered.restarted).toBe(false)
    expect(recovered.previousRuntimeId).toBeNull()
  })

  it('exposes desktopInstance on OrcaRuntimeService.getStatus()', () => {
    const runtime = new OrcaRuntimeService(null)
    const status = runtime.getStatus()
    expect(status.desktopInstance).toBeDefined()
    expect(status.desktopInstance?.runtimeId).toBe(status.runtimeId)
    expect(status.desktopInstance?.pid).toBe(process.pid)
    expect(status.desktopInstance?.restarted).toBe(false)
    if (process.platform === 'linux') {
      expect(status.desktopInstance?.uid).toBe(process.getuid?.() ?? null)
      expect(status.desktopInstance?.processStartTimeTicks).toMatch(/^\d+$/)
    }
  })
})
