import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { probeAgentProcessPresence } from '../../../shared/agent-status/process/agent-process-presence-probe'
import { readHostAgentProcess } from './windows-hook-agent-process'

const addon = vi.hoisted(() => ({ available: true, creationTimes: new Map<number, number>() }))
vi.mock('../../windows/windows-process-table', () => ({
  isWindowsProcessStartTimeAvailable: () => addon.available,
  readWindowsProcessCreationTime: (pid: number) => addon.creationTimes.get(pid) ?? null
}))

describe('probeAgentProcessPresence on Windows', () => {
  let platform: PropertyDescriptor | undefined
  beforeEach(() => {
    platform = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    addon.available = true
    addon.creationTimes.clear()
  })
  afterEach(() => {
    if (platform) {
      Object.defineProperty(process, 'platform', platform)
    }
  })

  it('proves the hook-reported agent live only while that same process runs', async () => {
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'], {
      stdio: 'ignore'
    })
    const pid = child.pid!
    addon.creationTimes.set(pid, 1_704_067_200_123)
    const identity = { pid, platform: 'win32' as const, startTime: '1704067200123' }
    try {
      expect(await probeAgentProcessPresence(identity, readHostAgentProcess)).toBe('live')
      // Another process now holds the PID: its creation time differs from the hook's.
      expect(
        await probeAgentProcessPresence(
          { ...identity, startTime: '1704067100000' },
          readHostAgentProcess
        )
      ).toBe('exited')
      addon.available = false
      expect(await probeAgentProcessPresence(identity, readHostAgentProcess)).toBe('unverifiable')
      addon.available = true
      // Access denied can't tell a running agent from an exited one whose handle Orca still holds.
      const denied = vi.spyOn(process, 'kill').mockImplementationOnce(() => {
        throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
      })
      expect(await probeAgentProcessPresence(identity, readHostAgentProcess)).toBe('unverifiable')
      denied.mockRestore()
    } finally {
      child.kill()
      await once(child, 'exit')
    }
    expect(await probeAgentProcessPresence(identity, readHostAgentProcess)).toBe('exited')
    // A gone PID needs no creation time to prove the exit.
    addon.available = false
    expect(await probeAgentProcessPresence(identity, readHostAgentProcess)).toBe('exited')
  })
})
