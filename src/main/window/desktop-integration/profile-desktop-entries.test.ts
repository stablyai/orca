import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrcaProfileSummary } from '../../../shared/orca-profiles/orca-profiles'
import { syncProfileDesktopEntries } from './profile-desktop-entries'

const APP_IMAGE_PATH = '/home/user/Downloads/orca-linux.AppImage'

const roots: string[] = []
function applicationsDir(): string {
  const dataHome = mkdtempSync(join(tmpdir(), 'orca-desktop-entries-'))
  roots.push(dataHome)
  process.env.XDG_DATA_HOME = dataHome
  return join(dataHome, 'applications')
}

function profile(id: string, name: string): OrcaProfileSummary {
  return {
    id,
    name,
    avatar: { kind: 'initials', initials: name.slice(0, 1).toUpperCase(), color: 'neutral' },
    kind: 'local',
    createdAt: 0,
    updatedAt: 0,
    lastOpenedAt: 0
  }
}

beforeEach(() => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
})

afterEach(() => {
  vi.restoreAllMocks()
  delete process.env.APPIMAGE
  delete process.env.XDG_DATA_HOME
  Reflect.deleteProperty(process, 'defaultApp')
  for (const dir of roots.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('syncProfileDesktopEntries', () => {
  it('uses $APPIMAGE, not the ephemeral mount execPath, for profile launchers', () => {
    const dir = applicationsDir()
    process.env.APPIMAGE = APP_IMAGE_PATH

    syncProfileDesktopEntries([profile('a', 'Work'), profile('b', 'Personal')])

    const written = readFileSync(join(dir, 'orca-profile-a.desktop'), 'utf8')
    expect(written).toContain(`Exec="${APP_IMAGE_PATH}" --orca-profile=a`)
    expect(written).not.toContain(process.execPath)
  })

  it('falls back to process.execPath outside an AppImage, and adds no base entry (deb/rpm ship one)', () => {
    const dir = applicationsDir()

    syncProfileDesktopEntries([profile('a', 'Work'), profile('b', 'Personal')])

    expect(readFileSync(join(dir, 'orca-profile-a.desktop'), 'utf8')).toContain(
      `Exec="${process.execPath}" --orca-profile=a`
    )
    expect(existsSync(join(dir, 'orca-ide.desktop'))).toBe(false)
  })

  it('writes nothing for an unpackaged dev launch, whose execPath is the bare electron binary', () => {
    const dir = applicationsDir()
    Object.defineProperty(process, 'defaultApp', { value: true, configurable: true })

    syncProfileDesktopEntries([profile('a', 'Work'), profile('b', 'Personal')])

    expect(existsSync(dir)).toBe(false)
  })

  it('self-heals the base orca-ide.desktop entry for a single-profile AppImage run', () => {
    const dir = applicationsDir()
    process.env.APPIMAGE = APP_IMAGE_PATH

    syncProfileDesktopEntries([profile('a', 'Default')])

    expect(readFileSync(join(dir, 'orca-ide.desktop'), 'utf8')).toContain(
      `Exec="${APP_IMAGE_PATH}"`
    )
    expect(readdirSync(dir)).toEqual(['orca-ide.desktop'])
  })

  it('keeps the base entry alongside the profile entries for a multi-profile AppImage run', () => {
    const dir = applicationsDir()
    process.env.APPIMAGE = APP_IMAGE_PATH

    syncProfileDesktopEntries([profile('a', 'Work'), profile('b', 'Personal')])

    expect(readdirSync(dir).sort()).toEqual([
      'orca-ide.desktop',
      'orca-profile-a.desktop',
      'orca-profile-b.desktop'
    ])
  })

  it('writes nothing for a single profile outside an AppImage', () => {
    const dir = applicationsDir()

    syncProfileDesktopEntries([profile('a', 'Default')])

    expect(existsSync(dir)).toBe(false)
  })

  it('drops profile entries when the count falls back to one, but keeps the base entry', () => {
    const dir = applicationsDir()
    process.env.APPIMAGE = APP_IMAGE_PATH
    syncProfileDesktopEntries([profile('a', 'Work'), profile('b', 'Personal')])

    syncProfileDesktopEntries([profile('a', 'Work')])

    expect(readdirSync(dir)).toEqual(['orca-ide.desktop'])
  })
})
