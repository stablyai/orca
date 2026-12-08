import { describe, expect, it } from 'vitest'
import {
  getRemoteHostPlatform,
  normalizeRemoteHome,
  remoteDirname,
  validateRemoteHome
} from './ssh-remote-platform'

describe('remote host path helpers', () => {
  const win = getRemoteHostPlatform('win32-x64')
  const linux = getRemoteHostPlatform('linux-x64')

  it('preserves Windows drive and UNC roots and strips trailing slashes in remoteDirname', () => {
    expect(remoteDirname('C:\\node.exe', win)).toBe('C:/')
    expect(remoteDirname('C:\\', win)).toBe('C:/')
    expect(remoteDirname('C:\\Program Files\\nodejs\\', win)).toBe('C:/Program Files')
    expect(remoteDirname('\\\\server\\share', win)).toBe('//server/share')
    expect(remoteDirname('\\\\server\\share\\dir\\', win)).toBe('//server/share')
  })

  it('strips trailing slashes in POSIX remoteDirname', () => {
    expect(remoteDirname('/home/user/slot/', linux)).toBe('/home/user')
    expect(remoteDirname('/slot/', linux)).toBe('/')
  })

  it('keeps a Windows drive-root home valid after normalization', () => {
    const home = normalizeRemoteHome('C:\\', win)
    expect(home).toBe('C:/')
    expect(validateRemoteHome(home, win)).toBe(true)
  })
})
