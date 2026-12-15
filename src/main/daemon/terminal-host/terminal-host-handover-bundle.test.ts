import { describe, expect, it } from 'vitest'
import { isHandoverPathInsideDir } from './terminal-host-handover-bundle'

describe('isHandoverPathInsideDir', () => {
  it('enforces a path-segment boundary, not a string prefix', () => {
    expect(isHandoverPathInsideDir('/run/orca-daemon-evil/bundle.json', '/run/orca-daemon')).toBe(
      false
    )
    expect(isHandoverPathInsideDir('/run/orca-daemon/bundle.json', '/run/orca-daemon')).toBe(true)
    expect(isHandoverPathInsideDir('/run/orca-daemon', '/run/orca-daemon')).toBe(false)
  })

  it('treats a backslash as a filename character on POSIX, not a separator', () => {
    if (process.platform === 'win32') {
      return
    }
    // A sibling file literally named "orca-daemon\evil.json" lives beside the dir.
    expect(isHandoverPathInsideDir('/run/orca-daemon\\evil.json', '/run/orca-daemon')).toBe(false)
    // NFC-equivalent but byte-distinct paths are different directories only where the host
    // is byte-exact (Linux); darwin folds Unicode, matching its filesystem semantics.
    if (process.platform === 'linux') {
      expect(
        isHandoverPathInsideDir('/home/cafe\u0301/daemon/bundle.json', '/home/caf\u00e9/daemon')
      ).toBe(false)
    }
  })

  it('contains children of the filesystem root', () => {
    expect(isHandoverPathInsideDir('/bundle.json', '/')).toBe(true)
  })

  it('resolves dot segments before comparing', () => {
    expect(
      isHandoverPathInsideDir('/run/orca-daemon/../evil/bundle.json', '/run/orca-daemon')
    ).toBe(false)
  })
})

describe('isHandoverPathInsideDir on Windows paths', () => {
  it('matches case-insensitively on win32', () => {
    if (process.platform !== 'win32') {
      return
    }
    expect(
      isHandoverPathInsideDir('C:\\Users\\A\\Daemon\\bundle.json', 'C:\\Users\\a\\daemon')
    ).toBe(true)
    expect(
      isHandoverPathInsideDir('C:\\Users\\a\\daemon-evil\\bundle.json', 'C:\\Users\\a\\daemon')
    ).toBe(false)
  })
})
