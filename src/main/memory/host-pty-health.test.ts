import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readPtyHeadroom } from '../../shared/diagnostics/pty-headroom'
import { collectHostPtyHealth, countDarwinPtyDevices, parseLinuxPtyUsage } from './host-pty-health'

const procRead = vi.hoisted(() => vi.fn())
vi.mock('../../shared/file-content/node-bounded-file-reader', () => ({
  readNodeFileWithinLimit: (file: string, maxBytes: number) => procRead(file, maxBytes)
}))

describe('countDarwinPtyDevices', () => {
  it('counts cloned ttysNNN devices and excludes the static legacy tty nodes', () => {
    const entries = [
      'ttys0',
      'ttys1',
      'ttysf',
      'ttys000',
      'ttys001',
      'ttys1ff',
      'tty',
      'ptmx',
      'ttys0000',
      'ttys00g',
      'console'
    ]
    expect(countDarwinPtyDevices(entries)).toBe(3)
    expect(countDarwinPtyDevices([])).toBe(0)
  })
})

describe('parseLinuxPtyUsage', () => {
  it('reads the nr counter including zero, and rejects anything unmeasured', () => {
    expect(parseLinuxPtyUsage('20\n')).toBe(20)
    expect(parseLinuxPtyUsage('0')).toBe(0)
    expect(parseLinuxPtyUsage('  4096  ')).toBe(4096)
    expect(parseLinuxPtyUsage('')).toBeNull()
    expect(parseLinuxPtyUsage('-1')).toBeNull()
    expect(parseLinuxPtyUsage('12x')).toBeNull()
    expect(parseLinuxPtyUsage('1.5')).toBeNull()
    expect(parseLinuxPtyUsage('99999999999999999999')).toBeNull()
  })
})

// Why: faking process.platform does not swap node:path; on Windows the collector requests backslash paths.
const posixKey = (file: string) => file.replaceAll('\\', '/')

describe('collectHostPtyHealth on Linux', () => {
  const originalPlatform = process.platform
  // A devpts instance capped far below the host pool: pairing its max= with kernel.pty.nr fakes exhaustion.
  const mounts = 'devpts /dev/pts devpts rw,nosuid,noexec,relatime,gid=5,mode=620,max=128 0 0\n'

  beforeEach(() => {
    vi.useFakeTimers()
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    procRead.mockReset()
    procRead.mockImplementation(async (file: string) => {
      const key = posixKey(file)
      if (key === '/proc/sys/kernel/pty/max') {
        return { buffer: Buffer.from('4096\n') }
      }
      if (key === '/proc/sys/kernel/pty/nr') {
        return { buffer: Buffer.from('128\n') }
      }
      if (key === '/proc/self/mounts') {
        return { buffer: Buffer.from(mounts) }
      }
      throw Object.assign(new Error('absent'), { code: 'ENOENT' })
    })
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { configurable: true, value: originalPlatform })
    vi.useRealTimers()
  })

  it('pairs the host-wide max with the host-wide nr counter, never a devpts mount cap', async () => {
    vi.setSystemTime(0)
    const health = await collectHostPtyHealth()
    expect(health).toEqual({ limit: 4096, used: 128, orcaOwned: 0 })
    expect(readPtyHeadroom(health).state).toBe('ok')
    expect(procRead.mock.calls.map(([file]) => posixKey(file))).not.toContain('/proc/self/mounts')
  })

  it('reports an unknown limit when the host-wide max is unreadable, without falling back to mount caps', async () => {
    // Past the cached limit's TTL so the failed probe is exercised, not the previous success.
    vi.setSystemTime(120_000)
    procRead.mockImplementation(async (file: string) => {
      if (posixKey(file) === '/proc/sys/kernel/pty/nr') {
        return { buffer: Buffer.from('128\n') }
      }
      throw Object.assign(new Error('absent'), { code: 'ENOENT' })
    })
    const health = await collectHostPtyHealth()
    expect(health).toEqual({ limit: null, used: 128, orcaOwned: 0 })
    expect(readPtyHeadroom(health).state).toBe('unknown')
    expect(procRead.mock.calls.map(([file]) => posixKey(file))).not.toContain('/proc/self/mounts')
  })
})
