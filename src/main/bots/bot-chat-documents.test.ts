import { mkdtemp, mkdir, readFile, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { prepareBotChatDocuments } from './bot-chat-documents'

it('uses the configured legacy ID for an empty original but not for a missing file', async () => {
  const home = await mkdtemp(join(tmpdir(), 'orca-empty-legacy-home-'))
  try {
    await writeFile(
      join(home, 'chat-documents.json'),
      '{"version":1,"sourceDirectory":".","legacyHomeSessionId":"old-home"}'
    )
    const missing = await prepareBotChatDocuments(home)
    expect(missing?.legacyHomeSessionId).toBeNull()
    const original = join(home, 'Meeting Note.md')
    await writeFile(original, '')
    const found = await prepareBotChatDocuments(home, 'old-home', true)
    expect(found?.legacyHomeSessionId).toBe('old-home')
    expect(found?.bodyPath).toBe(join(home, 'Meeting Note · 본문.md'))
    expect(await readFile(original, 'utf8')).toBe('')
    expect(await readdir(home)).not.toContain('대화 기록')
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

it('reuses the historical Home and gives its replacement and other conversations permanent notes', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'orca-chat-documents-'))
  try {
    const home = join(fixture, 'bot')
    const source = join(fixture, 'source')
    await Promise.all([mkdir(home), mkdir(source)])
    const original = '---\r\nhome_chat_id: "home"\r\n---\r\n# Existing Home\r\n'
    await Promise.all([
      writeFile(
        join(home, 'chat-documents.json'),
        JSON.stringify({ version: 1, sourceDirectory: source })
      ),
      writeFile(join(source, 'Meeting Note.md'), original)
    ])
    const former = await prepareBotChatDocuments(home, 'home', true)
    expect(former?.legacyHomeSessionId).toBe('home')
    expect(await readFile(former!.bodyPath!, 'utf8')).toBe('# Existing Home\r\n')
    const [next, alsoNext] = await Promise.all([
      prepareBotChatDocuments(home, 'new-home', true),
      prepareBotChatDocuments(home, 'new-home', true)
    ])
    expect(next?.bodyPath).toBe(alsoNext?.bodyPath)
    expect(next?.bodyPath).not.toBe(former?.bodyPath)
    expect(await readFile(next!.bodyPath!, 'utf8')).toBe('')
    expect(await readFile(join(source, '대화 기록', 'new-home', 'Meeting Note.md'), 'utf8')).toBe(
      '---\nhome_chat_id: "new-home"\n---\n'
    )
    const side = await prepareBotChatDocuments(home, 'side', false)
    await writeFile(side!.bodyPath!, '# Existing side note\n')
    expect(
      await readFile((await prepareBotChatDocuments(home, 'side', false))!.bodyPath!, 'utf8')
    ).toBe('# Existing side note\n')
    expect(await readFile(join(source, 'Meeting Note.md'), 'utf8')).toBe(original)
  } finally {
    await rm(fixture, { recursive: true, force: true })
  }
})

it('merges legacy listings without touching them and advances only new or edited links', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'orca-chat-results-'))
  try {
    const legacyFolder = join(fixture, '대화 기록', 'archived-chat')
    await mkdir(legacyFolder, { recursive: true })
    await writeFile(join(fixture, 'chat-documents.json'), '{"version":1,"sourceDirectory":"."}')
    const shared = join(fixture, '결과물.md')
    const legacy = join(legacyFolder, '결과물.md')
    const original =
      '# Side results\n\n- [Duplicate](../../one.md) · prior entry\n- [Archived report](<archived file.md>)\n'
    await writeFile(legacy, original)
    await utimes(legacy, 1_000, 1_000)
    await writeFile(shared, '# Results\n\n- [Original](one.md) · current entry\n')
    await utimes(shared, 2_000, 2_000)

    const initial = await prepareBotChatDocuments(fixture)
    const merged = await readFile(shared, 'utf8')
    expect(initial?.resultsRevision).toBeTruthy()
    expect(merged.match(/one\.md/gu)).toHaveLength(1)
    expect(merged).toContain('[Original]')
    expect(merged).toContain('archived%20file.md')
    expect(await readFile(legacy, 'utf8')).toBe(original)
    expect((await prepareBotChatDocuments(fixture))?.resultsRevision).toBe(initial?.resultsRevision)

    await writeFile(legacy, `${original}- [New side result](new.md)\n`)
    await utimes(legacy, 3_000, 3_000)
    await prepareBotChatDocuments(fixture)
    const first = await readFile(shared, 'utf8')
    expect(first.indexOf('[New side result]')).toBeLessThan(first.indexOf('[Original]'))
    expect(first).not.toContain('[Duplicate]')

    await writeFile(shared, first.replace('[Original]', '[Edited original]'))
    await utimes(shared, 4_000, 4_000)
    const latest = await prepareBotChatDocuments(fixture)
    const reordered = await readFile(shared, 'utf8')
    expect(latest?.resultsRevision).not.toBe(initial?.resultsRevision)
    expect(reordered.indexOf('[Edited original]')).toBeLessThan(
      reordered.indexOf('[New side result]')
    )
  } finally {
    await rm(fixture, { recursive: true, force: true })
  }
})

it.skipIf(process.platform === 'win32')(
  'refuses a conversation directory redirected outside its configured root',
  async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'orca-chat-documents-'))
    try {
      const home = join(fixture, 'bot')
      const outside = join(fixture, 'outside')
      await Promise.all([mkdir(home), mkdir(outside)])
      await writeFile(join(home, 'chat-documents.json'), '{"version":1,"sourceDirectory":"."}')
      await symlink(outside, join(home, '대화 기록'), 'dir')
      await expect(prepareBotChatDocuments(home, 'side', false)).rejects.toThrow('real directory')
      expect(await readdir(outside)).toEqual([])
    } finally {
      await rm(fixture, { recursive: true, force: true })
    }
  }
)
