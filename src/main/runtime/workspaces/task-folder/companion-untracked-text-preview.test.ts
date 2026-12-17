import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { readUntrackedTextPreview } from './companion-untracked-text-preview'

const tempDirs: string[] = []

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

async function writeTempFile(content: string | Uint8Array): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-untracked-preview-'))
  tempDirs.push(dir)
  const filePath = path.join(dir, 'notes.txt')
  await fs.writeFile(filePath, content)
  return filePath
}

it('holds back an emoji the byte cap splits', async () => {
  // 'ab' + 😀 is 6 bytes, so a 4-byte cap ends two bytes into the emoji.
  const filePath = await writeTempFile('ab😀')
  await expect(readUntrackedTextPreview(filePath, 4, true)).resolves.toBe('ab')
})

it('decodes an uncut file as is, including a trailing partial character', async () => {
  const filePath = await writeTempFile('ab😀')
  await expect(readUntrackedTextPreview(filePath, 64, false)).resolves.toBe('ab😀')
  const brokenPath = await writeTempFile(Buffer.from([0x61, 0xf0, 0x9f]))
  await expect(readUntrackedTextPreview(brokenPath, 64, false)).resolves.toBe('a�')
})

it('returns null for binary content', async () => {
  const filePath = await writeTempFile('a\0b')
  await expect(readUntrackedTextPreview(filePath, 64, false)).resolves.toBeNull()
})
