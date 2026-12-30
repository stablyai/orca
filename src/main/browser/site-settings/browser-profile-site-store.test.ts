import type * as NodeFs from 'node:fs'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  configureBrowserSiteDisplayStore,
  getBrowserSiteDisplay,
  updateBrowserSiteDisplay
} from './display/browser-site-display-store'
import {
  BROWSER_SITE_PERMISSIONS_FILE_NAME,
  browserSitePermissionsSaved,
  configureBrowserSitePermissionStore,
  forgetBrowserSitePermissions,
  getBrowserSitePermissionDecision,
  listBrowserSitePermissions,
  setBrowserSitePermissionDecisions
} from './permissions/browser-site-permission-store'

const readFailure = vi.hoisted((): { code: string | null } => ({ code: null }))

vi.mock('electron', () => ({ app: { getPath: () => '/unused' } }))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  return {
    ...actual,
    readFileSync: (...args: Parameters<typeof actual.readFileSync>) => {
      if (readFailure.code && String(args[0]).includes('browser-site-')) {
        throw Object.assign(new Error(readFailure.code), { code: readFailure.code })
      }
      return actual.readFileSync(...args)
    }
  }
})

const MEET = 'https://meet.example'
const TRACKER = 'https://tracker.example'
const NEW_SITE = 'https://new.example'

const saved = {
  work: { [MEET]: { camera: 'allow', microphone: 'block' }, [TRACKER]: { location: 'block' } },
  home: { [TRACKER]: { notifications: 'block' } }
}

let directory: string
let file: string

function onDisk(): unknown {
  return JSON.parse(readFileSync(file, 'utf8')).profiles
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  directory = mkdtempSync(join(tmpdir(), 'orca-site-store-'))
  file = join(directory, BROWSER_SITE_PERMISSIONS_FILE_NAME)
  writeFileSync(file, JSON.stringify({ version: 1, profiles: saved }))
  configureBrowserSitePermissionStore(directory)
  configureBrowserSiteDisplayStore(directory)
})

afterEach(() => {
  readFailure.code = null
  rmSync(directory, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('site settings whose file cannot be read', () => {
  it.each(['EBUSY', 'EMFILE', 'EACCES'])('keeps every saved answer after %s', (code) => {
    readFailure.code = code
    expect(getBrowserSitePermissionDecision('work', TRACKER, 'location')).toBeUndefined()
    readFailure.code = null

    expect(getBrowserSitePermissionDecision('work', TRACKER, 'location')).toBe('block')
    setBrowserSitePermissionDecisions('work', NEW_SITE, ['camera'], 'allow')
    expect(onDisk()).toEqual({
      ...saved,
      work: { ...saved.work, [NEW_SITE]: { camera: 'allow' } }
    })
  })

  it('uses an answer given meanwhile at once, and adds it to the saved ones later', () => {
    readFailure.code = 'EBUSY'
    setBrowserSitePermissionDecisions('work', MEET, ['location'], 'allow')
    expect(browserSitePermissionsSaved()).toBe(false)
    expect(getBrowserSitePermissionDecision('work', MEET, 'location')).toBe('allow')
    readFailure.code = null
    expect(onDisk()).toEqual(saved)

    expect(listBrowserSitePermissions('work')).toHaveLength(2)
    expect(browserSitePermissionsSaved()).toBe(true)
    expect(onDisk()).toEqual({
      ...saved,
      work: { ...saved.work, [MEET]: { ...saved.work[MEET], location: 'allow' } }
    })
  })

  it('forgets an answer or a profile the user removed meanwhile', () => {
    readFailure.code = 'EBUSY'
    setBrowserSitePermissionDecisions('work', MEET, ['camera'], null)
    forgetBrowserSitePermissions('home')
    readFailure.code = null

    expect(getBrowserSitePermissionDecision('work', MEET, 'camera')).toBeUndefined()
    expect(onDisk()).toEqual({ work: { ...saved.work, [MEET]: { microphone: 'block' } } })
  })

  it('keeps the other display settings of a site', () => {
    updateBrowserSiteDisplay('work', MEET, { colorScheme: 'dark' })
    configureBrowserSiteDisplayStore(join(directory, 'other'))
    getBrowserSiteDisplay('work', MEET)
    configureBrowserSiteDisplayStore(directory)

    readFailure.code = 'EMFILE'
    updateBrowserSiteDisplay('work', MEET, { fitWidth: true })
    expect(getBrowserSiteDisplay('work', MEET)).toEqual({ fitWidth: true })
    readFailure.code = null
    expect(getBrowserSiteDisplay('work', MEET)).toEqual({ fitWidth: true, colorScheme: 'dark' })
  })
})

it('saves an answer again when it is repeated after a failed save', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(listBrowserSitePermissions('work')).toHaveLength(2)
  rmSync(file)
  // A folder in the file's place makes the save fail.
  mkdirSync(file)
  setBrowserSitePermissionDecisions('work', NEW_SITE, ['camera'], 'block')
  expect(browserSitePermissionsSaved()).toBe(false)
  rmSync(file, { recursive: true })

  setBrowserSitePermissionDecisions('work', NEW_SITE, ['camera'], 'block')
  expect(browserSitePermissionsSaved()).toBe(true)
  expect(onDisk()).toEqual({ ...saved, work: { ...saved.work, [NEW_SITE]: { camera: 'block' } } })
})

it('starts empty when the file is missing', () => {
  rmSync(file)
  setBrowserSitePermissionDecisions('work', NEW_SITE, ['camera'], 'block')
  expect(onDisk()).toEqual({ work: { [NEW_SITE]: { camera: 'block' } } })
})
