import { describe, expect, it } from 'vitest'
import { parseMount, verdictFor, windowsDriveLetter } from './local-volume-check'

const MOUNTS = [
  '/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse, protect, root data)',
  '//me@nas.local/Home on /Volumes/Home (smbfs, nodev, nosuid, mounted by me)',
  '/dev/disk5s2 on /Volumes/Old Disk (hfs, local, nodev, nosuid, journaled)',
  '/dev/disk4s1 on /Volumes/My Disk (apfs, local, nodev, nosuid, journaled)'
].join('\n')

const verdict = (mountPoint: string) => verdictFor(parseMount(MOUNTS, mountPoint))

describe('volume verdicts', () => {
  it('acts only on local volumes with fine timestamps, and knows nothing of unlisted ones', () => {
    expect(verdict('/System/Volumes/Data')).toBe('ok')
    expect(verdict('/Volumes/My Disk')).toBe('ok')
    expect(verdict('/Volumes/Home')).toBe('network')
    expect(verdict('/Volumes/Old Disk')).toBe('volume-type')
    expect(verdict('/Volumes/Missing')).toBeNull()
    expect(verdictFor({ type: 'exfat', local: true })).toBe('volume-type')
    expect(verdictFor({ type: 'ntfs', local: true })).toBe('ok')
  })
})

describe('windowsDriveLetter', () => {
  it('extracts uppercase drive letters for standard and extended-length local paths', () => {
    expect(windowsDriveLetter('C:\\repo')).toBe('C')
    expect(windowsDriveLetter('c:/repo')).toBe('C')
    expect(windowsDriveLetter('C:\\')).toBe('C')
    expect(windowsDriveLetter('\\\\?\\C:\\repo')).toBe('C')
    expect(windowsDriveLetter('\\\\?\\c:\\long\\path')).toBe('C')
    expect(windowsDriveLetter('\\\\?\\C:\\')).toBe('C')
  })

  it('rejects UNC, device namespace, volume GUID, drive-relative, and POSIX paths', () => {
    expect(windowsDriveLetter('\\\\server\\share\\repo')).toBeNull()
    expect(windowsDriveLetter('//server/share/repo')).toBeNull()
    expect(windowsDriveLetter('\\\\?\\UNC\\server\\share\\repo')).toBeNull()
    expect(windowsDriveLetter('\\\\.\\C:')).toBeNull()
    expect(windowsDriveLetter('\\\\.\\pipe\\orca')).toBeNull()
    expect(windowsDriveLetter('\\\\?\\Volume{12345678-1234-1234-1234-1234567890ab}\\')).toBeNull()
    expect(windowsDriveLetter('C:relative\\path')).toBeNull()
    expect(windowsDriveLetter('\\\\?\\C:relative')).toBeNull()
    expect(windowsDriveLetter('/Users/me/repo')).toBeNull()
    expect(windowsDriveLetter('')).toBeNull()
  })
})
