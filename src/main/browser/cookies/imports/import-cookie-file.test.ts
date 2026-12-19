import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { BYTE_ORDER_MARK } from '../../../../shared/text/byte-order-mark'
import { importCookiesFromFile } from './import-cookie-file'

async function cookieFile(
  contents: string
): Promise<{ path: string; cleanup: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-cookie-import-'))
  const path = join(dir, 'cookies.json')
  await writeFile(path, contents, 'utf8')
  return {
    path,
    cleanup: () => rm(dir, { recursive: true, force: true })
  }
}

describe('importCookiesFromFile', () => {
  it('treats a cookie list with no BOM as empty', async () => {
    const file = await cookieFile('[]')
    try {
      expect(await importCookiesFromFile(file.path, 'persist:test')).toEqual({
        ok: false,
        reason: 'Cookie file is empty.',
        reasonCode: 'fileEmpty'
      })
    } finally {
      await file.cleanup()
    }
  })

  it('treats a cookie list saved with a UTF-8 BOM as empty', async () => {
    const file = await cookieFile(`${BYTE_ORDER_MARK}[]`)
    try {
      expect(await importCookiesFromFile(file.path, 'persist:test')).toEqual({
        ok: false,
        reason: 'Cookie file is empty.',
        reasonCode: 'fileEmpty'
      })
    } finally {
      await file.cleanup()
    }
  })

  it('rejects an empty file as invalid JSON', async () => {
    const file = await cookieFile('')
    try {
      expect(await importCookiesFromFile(file.path, 'persist:test')).toEqual({
        ok: false,
        reason: 'File is not valid JSON.',
        reasonCode: 'fileInvalidJson'
      })
    } finally {
      await file.cleanup()
    }
  })
})
