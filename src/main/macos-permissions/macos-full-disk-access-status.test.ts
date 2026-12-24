import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { probeMacosFullDiskAccess } from './macos-full-disk-access-status'

const USER_HOME = '/Users/example'
const USER_TCC_DB_PATH = join(
  USER_HOME,
  'Library',
  'Application Support',
  'com.apple.TCC',
  'TCC.db'
)
const SYSTEM_TCC_DB_PATH = '/Library/Application Support/com.apple.TCC/TCC.db'

function errnoError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code })
}

describe('probeMacosFullDiskAccess', () => {
  it.each([
    { homeDirectory: USER_HOME, userCode: 'ENOENT', systemOutcome: 'ok', expected: 'granted' },
    { homeDirectory: USER_HOME, userCode: 'ENOTDIR', systemOutcome: 'ok', expected: 'granted' },
    { homeDirectory: USER_HOME, userCode: 'ENOENT', systemOutcome: 'EPERM', expected: 'denied' },
    // POSIX mode restrictions on the root-owned system DB must not report a false TCC denial.
    { homeDirectory: USER_HOME, userCode: 'ENOENT', systemOutcome: 'EACCES', expected: 'unknown' },
    { homeDirectory: USER_HOME, userCode: 'ENOENT', systemOutcome: 'ENOENT', expected: 'unknown' },
    { homeDirectory: USER_HOME, userCode: 'EIO', systemOutcome: 'ok', expected: 'unknown' },
    { homeDirectory: '/', userCode: 'EACCES', systemOutcome: 'EACCES', expected: 'unknown' }
  ] as const)(
    'classifies home=$homeDirectory user=$userCode system=$systemOutcome as $expected',
    async ({ homeDirectory, userCode, systemOutcome, expected }) => {
      const status = await probeMacosFullDiskAccess({
        homeDirectory,
        readProbe: async (filePath) => {
          if (filePath === USER_TCC_DB_PATH) {
            throw errnoError(userCode)
          }
          if (filePath === SYSTEM_TCC_DB_PATH && systemOutcome !== 'ok') {
            throw errnoError(systemOutcome)
          }
        }
      })
      expect(status).toBe(expected)
    }
  )

  it('requires at least one readable byte from the TCC database', async () => {
    const homeDirectory = await mkdtemp(join(tmpdir(), 'orca-fda-probe-'))
    try {
      const tccDir = join(homeDirectory, 'Library', 'Application Support', 'com.apple.TCC')
      const tccDbPath = join(tccDir, 'TCC.db')
      await mkdir(tccDir, { recursive: true })
      await writeFile(tccDbPath, '')
      expect(await probeMacosFullDiskAccess({ homeDirectory })).toBe('unknown')

      await writeFile(tccDbPath, 'SQLite format 3\0')
      expect(await probeMacosFullDiskAccess({ homeDirectory })).toBe('granted')
    } finally {
      await rm(homeDirectory, { recursive: true, force: true })
    }
  })
})
