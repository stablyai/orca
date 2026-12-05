import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrcaProfileSummary } from '../../../shared/orca-profiles/orca-profiles'
import { syncProfileDesktopEntries } from './profile-desktop-entries'

const APP_IMAGE_PATH = '/home/user/Downloads/orca-linux.AppImage'
const USER_DATA = '/home/user/.config/orca-personal'
const OTHER_USER_DATA = '/home/user/.config/orca'

// Per-profile entries are keyed by data dir: orca-profile-<8 hex of the data dir>-<profile id>.desktop
const PROFILE_ENTRY = /^orca-profile-[0-9a-f]{8}-(.+)\.desktop$/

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

function sync(...profiles: OrcaProfileSummary[]): void {
  syncProfileDesktopEntries(profiles, USER_DATA)
}

/** File names of the per-profile entries, not counting the AppImage base entry. */
function profileEntryNames(dir: string): string[] {
  return readdirSync(dir)
    .filter((name) => PROFILE_ENTRY.test(name))
    .sort()
}

/** The one entry written for a profile id (single-store tests only). */
function readEntry(dir: string, profileId: string): string {
  const name = readdirSync(dir).find((n) => PROFILE_ENTRY.exec(n)?.[1] === profileId)
  if (name === undefined) {
    throw new Error(`no entry for profile ${profileId} in ${readdirSync(dir).join(', ')}`)
  }
  return readFileSync(join(dir, name), 'utf8')
}

beforeEach(() => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
})

afterEach(() => {
  vi.restoreAllMocks()
  delete process.env.APPIMAGE
  delete process.env.ORCA_DESKTOP_ENTRY_EXEC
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

    sync(profile('a', 'Work'), profile('b', 'Personal'))

    const written = readEntry(dir, 'a')
    expect(written).toContain(
      `Exec="${APP_IMAGE_PATH}" "--user-data-dir=${USER_DATA}" "--orca-profile=a"`
    )
    expect(written).not.toContain(process.execPath)
  })

  it('falls back to process.execPath outside an AppImage, and adds no base entry (deb/rpm ship one)', () => {
    const dir = applicationsDir()

    sync(profile('a', 'Work'), profile('b', 'Personal'))

    expect(readEntry(dir, 'a')).toContain(
      `Exec="${process.execPath}" "--user-data-dir=${USER_DATA}" "--orca-profile=a"`
    )
    expect(existsSync(join(dir, 'orca-ide.desktop'))).toBe(false)
  })

  it('opens the profile in the data dir it lives in, not the default one', () => {
    const dir = applicationsDir()

    syncProfileDesktopEntries(
      [profile('a', 'Work'), profile('b', 'Personal')],
      '/data with space/orca'
    )

    expect(readEntry(dir, 'a')).toContain('"--user-data-dir=/data with space/orca"')
  })

  it('lets a wrapper name the command that really starts Orca, ahead of $APPIMAGE and execPath', () => {
    const dir = applicationsDir()
    process.env.APPIMAGE = APP_IMAGE_PATH
    process.env.ORCA_DESKTOP_ENTRY_EXEC = 'orca-personal'

    sync(profile('a', 'Work'), profile('b', 'Personal'))

    const written = readEntry(dir, 'a')
    expect(written).toContain(
      `Exec="orca-personal" "--user-data-dir=${USER_DATA}" "--orca-profile=a"`
    )
    expect(written).not.toContain(APP_IMAGE_PATH)
  })

  it('writes nothing for an unpackaged dev launch, whose execPath is the bare electron binary', () => {
    const dir = applicationsDir()
    Object.defineProperty(process, 'defaultApp', { value: true, configurable: true })

    sync(profile('a', 'Work'), profile('b', 'Personal'))

    expect(existsSync(dir)).toBe(false)
  })

  it('self-heals the base orca-ide.desktop entry for a single-profile AppImage run', () => {
    const dir = applicationsDir()
    process.env.APPIMAGE = APP_IMAGE_PATH

    sync(profile('a', 'Default'))

    expect(readFileSync(join(dir, 'orca-ide.desktop'), 'utf8')).toContain(
      `Exec="${APP_IMAGE_PATH}"`
    )
    expect(readdirSync(dir)).toEqual(['orca-ide.desktop'])
  })

  it('keeps the base entry alongside the profile entries for a multi-profile AppImage run', () => {
    const dir = applicationsDir()
    process.env.APPIMAGE = APP_IMAGE_PATH

    sync(profile('a', 'Work'), profile('b', 'Personal'))

    expect(existsSync(join(dir, 'orca-ide.desktop'))).toBe(true)
    expect(profileEntryNames(dir)).toHaveLength(2)
  })

  it('writes nothing for a single profile outside an AppImage', () => {
    const dir = applicationsDir()

    sync(profile('a', 'Default'))

    expect(existsSync(dir)).toBe(false)
  })

  it('drops profile entries when the count falls back to one, but keeps the base entry', () => {
    const dir = applicationsDir()
    process.env.APPIMAGE = APP_IMAGE_PATH
    sync(profile('a', 'Work'), profile('b', 'Personal'))

    sync(profile('a', 'Work'))

    expect(readdirSync(dir)).toEqual(['orca-ide.desktop'])
  })

  it('keeps two data dirs apart: same profile ids, neither store overwrites or prunes the other', () => {
    const dir = applicationsDir()
    // Every store names its first profile `local-default`, so the ids collide across stores.
    syncProfileDesktopEntries(
      [profile('local-default', 'Work'), profile('x', 'New')],
      OTHER_USER_DATA
    )
    syncProfileDesktopEntries(
      [profile('local-default', 'Personal'), profile('y', 'ntmtst')],
      USER_DATA
    )
    expect(profileEntryNames(dir)).toHaveLength(4)

    // The personal store drops back to one profile: only its own entries go.
    syncProfileDesktopEntries([profile('local-default', 'Personal')], USER_DATA)

    const remaining = profileEntryNames(dir)
    expect(remaining).toHaveLength(2)
    for (const name of remaining) {
      expect(readFileSync(join(dir, name), 'utf8')).toContain(`--user-data-dir=${OTHER_USER_DATA}`)
    }
  })

  it('writes a newline in a profile name as an escape, never as a key of its own', () => {
    const dir = applicationsDir()

    sync(profile('a', 'Evil\nHidden=true\nExec=/bin/evil'), profile('b', 'Personal'))

    const lines = readEntry(dir, 'a').split('\n')
    expect(lines.map((line) => line.split('=')[0])).toEqual([
      '[Desktop Entry]',
      'Type',
      'Name',
      'GenericName',
      'Exec',
      'Icon',
      'Terminal',
      'StartupWMClass',
      'Categories',
      'X-Orca-Profile-Id',
      ''
    ])
    expect(lines).toContain('Name=Orca — Evil\\nHidden=true\\nExec=/bin/evil')
  })

  it('escapes the Exec characters a reader would expand, so launcher and data dir come back verbatim', () => {
    const dir = applicationsDir()
    process.env.ORCA_DESKTOP_ENTRY_EXEC = '/opt/my "orca"/$x `y`/bin'

    syncProfileDesktopEntries(
      [profile('a', 'Work'), profile('b', 'Personal')],
      '/data/100%/a "b" $c `d` \\e'
    )

    expect(readEntry(dir, 'a')).toContain(
      'Exec="/opt/my \\\\"orca\\\\"/\\\\$x \\\\`y\\\\`/bin" "--user-data-dir=/data/100%%/a \\\\"b\\\\" \\\\$c \\\\`d\\\\` \\\\\\\\e" "--orca-profile=a"'
    )
  })
})
