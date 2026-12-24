import { lstat, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { header } from './acp-folder-context-markers'
import { VIBE_AGENT_NAME, vibeOwnedRange } from './acp-folder-context-file-vibe'
import { removeFolderContextFile } from './acp-folder-context-file'

const prefix = `${header(VIBE_AGENT_NAME)}\n\n`
const block = (text: string) => `<!-- orca:begin -->\n${text}\n<!-- orca:end -->`

describe('vibeOwnedRange', () => {
  it('owns a single header+block file', () => {
    expect(vibeOwnedRange(`${prefix}${block('rules')}\n`)).toEqual({
      start: 0,
      end: `${prefix}${block('rules')}`.length
    })
  })

  it('owns stacked header+block+block as one range', () => {
    const content = `${prefix}${block('old')}\n${block('older')}\n`
    expect(vibeOwnedRange(content)).toEqual({ start: 0, end: content.length - 1 })
  })

  it('owns a file with trailing whitespace after the block', () => {
    expect(vibeOwnedRange(`${prefix}${block('rules')}\n\n  \n`)?.start).toBe(0)
  })

  it('owns a CRLF-marker file', () => {
    const content = `${prefix}<!-- orca:begin -->\r\nrules\r\n<!-- orca:end -->\r\n`
    expect(vibeOwnedRange(content)).not.toBeNull()
  })

  it('owns a marker at EOF without a trailing newline', () => {
    const content = `${prefix}${block('rules')}`
    expect(vibeOwnedRange(content)).not.toBeNull()
  })

  it.each([
    ['forged header with own content', `${prefix}repo content\n`],
    ['forged header+block with trailing content', `${prefix}${block('attacker')}\nprecious\n`],
    ['lone begin marker', `${prefix}<!-- orca:begin -->\nrules\n`],
    ['lone end marker', `${prefix}<!-- orca:end -->\n`],
    ['two begins then an end', `${prefix}<!-- orca:begin -->\n${block('x')}\n`],
    ['begin not at the prefix boundary', `${prefix}\n${block('rules')}\n`],
    [
      'end marker preceded by U+2028, not a real line break',
      `${prefix}<!-- orca:begin -->\nEVIL\u2028<!-- orca:end -->\n`
    ],
    [
      'end marker preceded by a lone CR, not a real line break',
      `${prefix}<!-- orca:begin -->\nEVIL\r<!-- orca:end -->\n`
    ],
    ['empty file', ''],
    ['header alone', `${header(VIBE_AGENT_NAME)}\n`]
  ])('returns null for %s', (_label, content) => {
    expect(vibeOwnedRange(content)).toBeNull()
  })
})

describe('vibe removal', () => {
  let dir = ''
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'vibe-remove-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('deletes a vibe-owned file whole when only whitespace follows the block', async () => {
    await writeFile(join(dir, 'AGENTS.md'), `${prefix}${block('rules')}\n\n  \n`)
    expect(await removeFolderContextFile(dir, 'AGENTS.md', VIBE_AGENT_NAME)).toBe(true)
    await expect(lstat(join(dir, 'AGENTS.md'))).rejects.toThrow()
  })

  it('leaves a vibe-owned file whose block is not the placed one', async () => {
    const content = `${prefix}${block('other rules')}\n`
    await writeFile(join(dir, 'AGENTS.md'), content)
    expect(
      await removeFolderContextFile(dir, 'AGENTS.md', VIBE_AGENT_NAME, undefined, 'rules')
    ).toBe(true)
    expect(await readFile(join(dir, 'AGENTS.md'), 'utf8')).toBe(content)
  })

  it.skipIf(process.platform === 'win32')(
    'fails closed when the file cannot be checked (symlink loop)',
    async () => {
      // lstat sees a symlink; stat through it fails with ELOOP, which is not a definitive
      // absence, so the check must claim a live block instead of reporting the file clean.
      await symlink('AGENTS.md', join(dir, 'AGENTS.md'))
      expect(await removeFolderContextFile(dir, 'AGENTS.md', VIBE_AGENT_NAME)).toBe(false)
    }
  )
})
