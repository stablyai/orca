import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { migrateOrcaDataToQuiboUserData } from './quibo-orca-data-migration'

let appData: string

beforeEach(() => {
  appData = mkdtempSync(join(tmpdir(), 'quibo-migration-'))
})

afterEach(() => {
  rmSync(appData, { recursive: true, force: true })
})

function write(path: string, content: string): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, content)
}

it('copies Orca data including plugin settings and leaves the Orca folder intact', () => {
  const orca = join(appData, 'orca')
  const quibo = join(appData, 'Quibo')
  write(join(orca, 'orca-data.json'), 'profile')
  write(join(orca, 'plugins-data', 'quibo.quibo-factory', 'settings.json'), '{"org":"a"}')
  write(join(orca, 'SingletonLock'), 'lock')
  write(join(orca, 'Cache', 'blob'), 'cache')

  const result = migrateOrcaDataToQuiboUserData({ appDataPath: appData, userDataPath: quibo })

  expect(result).toMatchObject({ status: 'copied', sourceFound: true })
  expect(
    readFileSync(join(quibo, 'plugins-data', 'quibo.quibo-factory', 'settings.json'), 'utf8')
  ).toBe('{"org":"a"}')
  expect(readFileSync(join(quibo, 'orca-data.json'), 'utf8')).toBe('profile')
  expect(existsSync(join(quibo, 'SingletonLock'))).toBe(false)
  expect(existsSync(join(quibo, 'Cache'))).toBe(false)
  expect(readFileSync(join(orca, 'orca-data.json'), 'utf8')).toBe('profile')
})

it('never overwrites Quibo files and runs only once', () => {
  const orca = join(appData, 'orca')
  const quibo = join(appData, 'Quibo')
  write(join(orca, 'plugins-data', 'quibo.quibo-factory', 'settings.json'), 'from-orca')
  write(join(quibo, 'plugins-data', 'quibo.quibo-factory', 'settings.json'), 'from-quibo')

  migrateOrcaDataToQuiboUserData({ appDataPath: appData, userDataPath: quibo })
  expect(
    readFileSync(join(quibo, 'plugins-data', 'quibo.quibo-factory', 'settings.json'), 'utf8')
  ).toBe('from-quibo')

  write(join(orca, 'later.json'), 'added-later')
  const second = migrateOrcaDataToQuiboUserData({ appDataPath: appData, userDataPath: quibo })
  expect(second.status).toBe('skipped')
  expect(existsSync(join(quibo, 'later.json'))).toBe(false)
})
