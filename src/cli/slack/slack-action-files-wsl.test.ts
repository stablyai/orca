import type * as fsPromises from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localFile, saveDownload } from './slack-action-files'

// The distro's files are reached through \\wsl.localhost, which no test host has; record what is opened instead.
const touched = vi.hoisted((): { paths: string[] } => ({ paths: [] }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof fsPromises>()
  return {
    ...actual,
    stat: async (path: string) => {
      touched.paths.push(path)
      return { isFile: () => true, size: 2 }
    },
    open: async (path: string) => {
      touched.paths.push(path)
      return { writeFile: async () => {}, close: async () => {} }
    }
  }
})

const DISTRO_NOTE = '\\\\wsl.localhost\\Ubuntu\\home\\me\\note.txt'
const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!

describe('connector files from a WSL shell whose cwd is under /mnt/c', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    vi.stubEnv('ORCA_CLI_CWD', 'C:\\proj')
    vi.stubEnv('ORCA_CLI_WSL_DISTRO', 'Ubuntu')
    touched.paths.length = 0
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', realPlatform)
    vi.unstubAllEnvs()
  })

  it('attaches a Linux absolute path from the distro', async () => {
    const file = await localFile('C:\\proj', '/home/me/note.txt')

    expect(touched.paths).toEqual([DISTRO_NOTE])
    expect(file.path).toBe(DISTRO_NOTE)
  })

  it('saves --out into the distro and reports the path the shell can open', async () => {
    const savedTo = await saveDownload('C:\\proj', '/home/me/note.txt', {
      id: 'f1',
      name: 'note.txt',
      data: Buffer.from('hi').toString('base64')
    })

    expect(touched.paths).toEqual([DISTRO_NOTE])
    expect(savedTo).toBe('/home/me/note.txt')
  })
})
