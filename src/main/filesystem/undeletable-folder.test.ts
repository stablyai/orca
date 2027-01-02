import { expect, it, vi } from 'vitest'
import * as transparentFs from './asar-transparent-fs'
import { ensureCheckoutDeletable } from './undeletable-folder'

vi.mock('./asar-transparent-fs', { spy: true })

it.skipIf(process.platform === 'win32')(
  'refuses the delete when the checkout itself cannot be read',
  async () => {
    const failure = Object.assign(new Error('EIO: i/o error, lstat'), { code: 'EIO' })
    vi.mocked(transparentFs.lstat).mockRejectedValue(failure)
    await expect(ensureCheckoutDeletable('/checkout')).rejects.toBe(failure)
  }
)
