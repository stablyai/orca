import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrcaProfileSummary } from '../../../shared/orca-profiles/orca-profiles'
import { syncProfileDesktopEntries } from './profile-desktop-entries'

const roots: string[] = []
function root(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orca-desktop-entries-'))
  roots.push(dir)
  return dir
}

function profile(id: string, name: string): OrcaProfileSummary {
  return { id, name } as OrcaProfileSummary
}

beforeEach(() => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
})

afterEach(() => {
  vi.restoreAllMocks()
  delete process.env.APPIMAGE
  delete process.env.XDG_DATA_HOME
  for (const dir of roots.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('syncProfileDesktopEntries', () => {
  it('uses $APPIMAGE, not the ephemeral mount execPath, for profile launchers', () => {
    const dir = root()
    process.env.XDG_DATA_HOME = dir
    process.env.APPIMAGE = '/home/user/Downloads/orca-linux.AppImage'

    syncProfileDesktopEntries([profile('a', 'Work'), profile('b', 'Personal')])

    const written = readFileSync(join(dir, 'applications', `orca-profile-${'a'}.desktop`), 'utf8')
    expect(written).toContain('Exec="/home/user/Downloads/orca-linux.AppImage" --orca-profile=a')
    expect(written).not.toContain(process.execPath)
  })

  it('falls back to process.execPath when $APPIMAGE is unset (deb/rpm installs)', () => {
    const dir = root()
    process.env.XDG_DATA_HOME = dir

    syncProfileDesktopEntries([profile('a', 'Work'), profile('b', 'Personal')])

    const written = readFileSync(join(dir, 'applications', `orca-profile-${'a'}.desktop`), 'utf8')
    expect(written).toContain(`Exec="${process.execPath}"`)
  })

  it('self-heals the base orca-ide.desktop entry for a single-profile AppImage run', () => {
    const dir = root()
    process.env.XDG_DATA_HOME = dir
    process.env.APPIMAGE = '/home/user/Downloads/orca-linux.AppImage'

    syncProfileDesktopEntries([profile('a', 'Default')])

    const written = readFileSync(join(dir, 'applications', 'orca-ide.desktop'), 'utf8')
    expect(written).toContain('Exec="/home/user/Downloads/orca-linux.AppImage"')
    expect(readdirSync(join(dir, 'applications'))).toEqual(['orca-ide.desktop'])
  })

  it('writes no base entry for a single profile outside an AppImage (deb/rpm already ship one)', () => {
    const dir = root()
    process.env.XDG_DATA_HOME = dir

    syncProfileDesktopEntries([profile('a', 'Default')])

    expect(existsSync(join(dir, 'applications'))).toBe(false)
  })
})
