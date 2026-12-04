import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  lstatSync,
  readlinkSync,
  unlinkSync,
  rmSync,
  existsSync
} from 'node:fs'
import type * as NodeFs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { syncCodexGlobalFilesIntoManagedHome } from './codex-home-paths'

const failures = vi.hoisted(() => ({ symlink: false }))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  return {
    ...actual,
    symlinkSync: (...args: Parameters<typeof actual.symlinkSync>) => {
      if (failures.symlink) {
        throw Object.assign(new Error('denied'), { code: 'EPERM' })
      }
      return actual.symlinkSync(...args)
    }
  }
})

let root = ''
afterEach(() => {
  failures.symlink = false
  vi.restoreAllMocks()
  if (root) {
    rmSync(root, { recursive: true, force: true })
  }
})

it.skipIf(process.platform === 'win32')('shares dotenv without replacing account files', () => {
  root = mkdtempSync(join(tmpdir(), 'codex-dotenv-sharing-'))
  const systemHomePath = join(root, 'system')
  const managedHomePath = join(root, 'account')
  mkdirSync(systemHomePath)
  mkdirSync(managedHomePath)
  const source = join(systemHomePath, '.env')
  const target = join(managedHomePath, '.env')
  const sync = () => syncCodexGlobalFilesIntoManagedHome({ systemHomePath, managedHomePath })
  sync()
  expect(existsSync(target)).toBe(false)
  writeFileSync(source, 'SYNTHETIC=default\n')
  writeFileSync(target, '')
  sync()
  expect(lstatSync(target).isSymbolicLink()).toBe(false)
  expect(readFileSync(target, 'utf8')).toBe('')
  writeFileSync(target, 'SYNTHETIC=account\n')
  sync()
  expect(readFileSync(target, 'utf8')).toBe('SYNTHETIC=account\n')
  unlinkSync(target)
  sync()
  expect(lstatSync(target).isSymbolicLink()).toBe(true)
  expect(readlinkSync(target)).toBe(source)
  writeFileSync(target, 'SYNTHETIC=shared-edit\n')
  expect(readFileSync(source, 'utf8')).toBe('SYNTHETIC=shared-edit\n')
  unlinkSync(source)
  sync()
  expect(existsSync(target)).toBe(false)
  expect(() => lstatSync(target)).toThrow()
})

it('never copies dotenv credentials when symlink creation is denied', () => {
  root = mkdtempSync(join(tmpdir(), 'codex-dotenv-denial-'))
  const systemHomePath = join(root, 'system')
  const managedHomePath = join(root, 'account')
  mkdirSync(systemHomePath)
  mkdirSync(managedHomePath)
  const source = join(systemHomePath, '.env')
  const target = join(managedHomePath, '.env')
  writeFileSync(source, 'SYNTHETIC=private\n')
  failures.symlink = true
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  syncCodexGlobalFilesIntoManagedHome({ systemHomePath, managedHomePath })
  expect(existsSync(target)).toBe(false)
  expect(existsSync(join(managedHomePath, '.orca-resource-copies', '.env.json'))).toBe(false)
  expect(readFileSync(source, 'utf8')).toBe('SYNTHETIC=private\n')
})
