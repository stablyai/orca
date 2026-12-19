import { describe, expect, it } from 'vitest'
import { createPgReader } from './pg-reader'

describe('factory database errors', () => {
  it('keep the driver code and drop its message, which quotes the DSN', async () => {
    // A socket directory that does not exist: the driver error names it, offline.
    const reader = await createPgReader({
      dsn: { env: 'DSN' },
      env: { DSN: 'host=/quibo-s3cret-dir user=u password=s3cret dbname=x' }
    })
    try {
      await expect(reader.tickets()).rejects.toThrow(/^Factory database query failed \(E[A-Z]+\)$/)
    } finally {
      await reader.close()
    }
  })
})
