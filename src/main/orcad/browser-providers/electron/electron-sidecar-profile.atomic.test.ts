import type * as FsPromises from 'node:fs/promises'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { launchOnElectronSidecarProfile } from './electron-sidecar-profile'

const failure = vi.hoisted(() => ({ armRecordWrite: false }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const writeFile: typeof actual.writeFile = async (path, data, options) => {
    if (failure.armRecordWrite && String(path).includes('browser-sidecar-profile.json')) {
      await actual.writeFile(path, 'half', options)
      throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
    }
    return actual.writeFile(path, data, options)
  }
  return { ...actual, writeFile }
})

describe('electron sidecar profile record atomic write', () => {
  let userDataPath: string
  let recordPath: string

  beforeEach(() => {
    userDataPath = mkdtempSync(join(tmpdir(), 'orca-orcad-sidecar-'))
    recordPath = join(userDataPath, 'browser-sidecar-profile.json')
    writeFileSync(recordPath, '{"profilePath":"/tmp/orcad-browser-old"}\n')
    // A file where the persistent profile belongs sends the launcher to a temporary profile.
    writeFileSync(join(userDataPath, 'browser-sidecar-profile'), '')
  })

  afterEach(() => {
    failure.armRecordWrite = false
    rmSync(userDataPath, { recursive: true, force: true })
  })

  it('keeps the previous record and leaves no temp file when the write runs out of space', async () => {
    failure.armRecordWrite = true

    await expect(
      launchOnElectronSidecarProfile(
        userDataPath,
        async () => {},
        async () => false
      )
    ).rejects.toThrow('no space left on device')

    expect(readFileSync(recordPath, 'utf8')).toBe('{"profilePath":"/tmp/orcad-browser-old"}\n')
    expect(readdirSync(userDataPath).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })
})
