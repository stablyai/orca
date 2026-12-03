import type * as NodeFsPromises from 'node:fs/promises'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { writeCredentialEnvelope } from './credential-file-io'

// windows-retry-file-operations imports the named rename binding, so it must be mocked at the module.
const renameMock = vi.hoisted(() => ({ fn: vi.fn<typeof NodeFsPromises.rename>() }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  renameMock.fn.mockImplementation(actual.rename)
  return { ...actual, rename: renameMock.fn }
})

const windowsIt = process.platform === 'win32' ? it : it.skip

windowsIt(
  'publishes nothing once a sync shouldPublish refuses during the rename backoff',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-credential-file-'))
    const path = join(dir, 'token.json')
    try {
      await writeCredentialEnvelope(path, 'old')
      renameMock.fn.mockClear()
      // A scanner holding the staged file releases it before the next attempt.
      renameMock.fn.mockImplementationOnce(async () => {
        throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' })
      })
      let checks = 0
      expect(
        await writeCredentialEnvelope(path, 'new', {
          shouldPublish: () => (checks += 1) <= 2
        })
      ).toBe(false)
      expect(checks).toBe(3)
      expect(renameMock.fn).toHaveBeenCalledTimes(1)
      expect(readFileSync(path, 'utf8')).toBe('old')
      expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([])
    } finally {
      renameMock.fn.mockClear()
      rmSync(dir, { recursive: true, force: true })
    }
  }
)

windowsIt('rechecks an async shouldPublish before every rename attempt too', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-credential-file-'))
  const path = join(dir, 'token.json')
  try {
    await writeCredentialEnvelope(path, 'old')
    renameMock.fn.mockImplementationOnce(async () => {
      throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' })
    })
    let checks = 0
    expect(
      await writeCredentialEnvelope(path, 'new', {
        shouldPublish: async () => (checks += 1) <= 2
      })
    ).toBe(false)
    expect(readFileSync(path, 'utf8')).toBe('old')
    expect(readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([])
  } finally {
    renameMock.fn.mockClear()
    rmSync(dir, { recursive: true, force: true })
  }
})
