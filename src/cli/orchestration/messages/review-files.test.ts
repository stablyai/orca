import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { getOptionalStructuredMessagePayload } from './message-payload'

it('binds review and completion phases to the same named content regardless of order', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-review-'))
  const phase = async (role: string, files: string) => {
    const payload = await getOptionalStructuredMessagePayload(
      new Map([
        ['type', 'worker_done'],
        ['phase', role],
        ['review-files', files]
      ]),
      dir
    )
    return JSON.parse(payload!).phase
  }
  try {
    await writeFile(join(dir, 'a'), 'draft')
    await writeFile(join(dir, 'b'), 'notes')
    const pass = await phase('review-pass', 'a,b')
    expect(pass).toMatch(/^review-pass:[a-f0-9]{64}$/)
    const expected = pass.replace('review-pass:', 'reviewed:')
    expect(await phase('reviewed', 'b,a')).toBe(expected)
    await writeFile(join(dir, 'a'), 'final')
    expect(await phase('reviewed', 'a,b')).not.toBe(expected)
    await expect(phase('reviewed', '../b')).rejects.toThrow(/relative paths/)
    await expect(phase('reviewed', 'a,missing')).rejects.toThrow(/ENOENT/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
