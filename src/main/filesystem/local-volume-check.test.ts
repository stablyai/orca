import { describe, expect, it } from 'vitest'
import { parseMountIsLocal } from './local-volume-check'

const MOUNTS = [
  '/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse, protect, root data)',
  '//me@nas.local/Home on /Volumes/Home (smbfs, nodev, nosuid, mounted by me)',
  'map auto_home on /System/Volumes/Data/home (autofs, automounted, nobrowse)',
  '/dev/disk4s1 on /Volumes/My Disk (apfs, local, nodev, nosuid, journaled)'
].join('\n')

describe('parseMountIsLocal', () => {
  it('reads MNT_LOCAL from the mount point, spaces included, and knows nothing of others', () => {
    expect(parseMountIsLocal(MOUNTS, '/System/Volumes/Data')).toBe(true)
    expect(parseMountIsLocal(MOUNTS, '/Volumes/My Disk')).toBe(true)
    expect(parseMountIsLocal(MOUNTS, '/Volumes/Home')).toBe(false)
    expect(parseMountIsLocal(MOUNTS, '/System/Volumes/Data/home')).toBe(false)
    expect(parseMountIsLocal(MOUNTS, '/Volumes/Missing')).toBeNull()
  })
})
