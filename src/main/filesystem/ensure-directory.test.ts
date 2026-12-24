import { statSync } from 'node:fs'
import { mkdir, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ensureDirectory } from './ensure-directory'

vi.mock('node:fs/promises', () => ({ mkdir: vi.fn(), stat: vi.fn() }))

function fsError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code })
}

describe('ensureDirectory', () => {
  afterEach(() => {
    vi.resetAllMocks()
  })

  it('accepts an existing directory when mkdir rejects, as Windows does for a drive root', async () => {
    vi.mocked(mkdir).mockRejectedValue(fsError('EPERM'))
    vi.mocked(stat).mockResolvedValue(statSync(tmpdir()))

    await expect(ensureDirectory('C:\\')).resolves.toBeUndefined()
  })

  it('rethrows the original mkdir error when the destination does not exist', async () => {
    const mkdirError = fsError('EPERM')
    vi.mocked(mkdir).mockRejectedValue(mkdirError)
    vi.mocked(stat).mockRejectedValue(fsError('ENOENT'))

    await expect(ensureDirectory('Q:\\missing')).rejects.toBe(mkdirError)
  })
})
