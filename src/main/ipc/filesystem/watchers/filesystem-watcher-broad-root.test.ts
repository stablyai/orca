import { describe, expect, it } from 'vitest'
import { isBroadUnboundedWatchRoot } from './filesystem-watcher-broad-root'

const identityRealpath = async (p: string): Promise<string> => p

describe('isBroadUnboundedWatchRoot', () => {
  it('matches filesystem roots, home directories, and home ancestors on POSIX without matching child repos', async () => {
    const deps = {
      platform: 'linux' as const,
      homes: ['/home/neil'],
      realpath: identityRealpath
    }
    expect(await isBroadUnboundedWatchRoot('/', deps)).toBe(true)
    expect(await isBroadUnboundedWatchRoot('/home', deps)).toBe(true)
    expect(await isBroadUnboundedWatchRoot('/home/neil', deps)).toBe(true)
    expect(await isBroadUnboundedWatchRoot('/home/neil/', deps)).toBe(true)

    expect(await isBroadUnboundedWatchRoot('/home/neil/orca', deps)).toBe(false)
    expect(await isBroadUnboundedWatchRoot('/home/neil-other', deps)).toBe(false)
    expect(await isBroadUnboundedWatchRoot('/tmp/workspace', deps)).toBe(false)
  })

  it('matches drive roots and user homes case-insensitively on Windows without matching child repos', async () => {
    const deps = {
      platform: 'win32' as const,
      homes: ['C:\\Users\\Neil'],
      realpath: identityRealpath
    }
    expect(await isBroadUnboundedWatchRoot('C:\\', deps)).toBe(true)
    expect(await isBroadUnboundedWatchRoot('c:\\users', deps)).toBe(true)
    expect(await isBroadUnboundedWatchRoot('c:\\users\\neil', deps)).toBe(true)

    expect(await isBroadUnboundedWatchRoot('C:\\Users\\Neil\\orca', deps)).toBe(false)
    expect(await isBroadUnboundedWatchRoot('C:\\Users\\Neil2', deps)).toBe(false)
    expect(await isBroadUnboundedWatchRoot('D:\\repos\\orca', deps)).toBe(false)
  })
})
