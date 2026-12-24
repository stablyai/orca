import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { localBotHomeFilesystem } from './bot-home'
import { botMemoryHistoryFiles, createBotMemoryHistory } from './bot-memory-history'
import { createBotMemoryRecord } from './bot-memory-record'
import { tagBotMemoryFile } from './bot-memory-file'
import { turnEndKeepOut } from './bot-memory-readd-guard'

async function withMemory(
  before: string,
  run: (context: {
    path: string
    folder: string
    record: ReturnType<typeof createBotMemoryRecord>
    oldTurnWrites: (text: string) => Promise<void>
  }) => Promise<void>
) {
  const folder = await mkdtemp(join(process.cwd(), '.memory-exact-history-'))
  const path = join(folder, 'MEMORY.md')
  const history = createBotMemoryHistory(botMemoryHistoryFiles(() => join(folder, 'history')))
  const record = createBotMemoryRecord(localBotHomeFilesystem, history)
  try {
    await writeFile(path, before)
    record.started('bot', before)
    const started = record.version('bot')
    await run({
      path,
      folder,
      record,
      oldTurnWrites: async (text) => {
        await writeFile(path, text)
        await record.after('bot', async (known) => {
          const tagged = await tagBotMemoryFile(
            localBotHomeFilesystem,
            folder,
            known ?? '',
            async () => null,
            turnEndKeepOut(record, { botId: 'bot' }, started, undefined)
          )
          if (!tagged) {
            throw new Error('The real file could not be tagged')
          }
          record.noted('bot', { kind: 'kept', sessionId: 'old-chat' }, tagged.kept)
          return tagged.text
        })
      }
    })
  } finally {
    await history.settled()
    await rm(folder, { recursive: true, force: true })
  }
}

it('keeps a permitted raw sibling from being normalized into the forgotten line', async () => {
  await withMemory('# Memory\n- hello\n', async ({ path, folder, record, oldTurnWrites }) => {
    expect(
      await record.forget('bot', folder, '- hello', { kind: 'owner' }, { exactLine: true })
    ).toBe(true)
    await oldTurnWrites('# Memory\n- hello  \n')
    expect(await readFile(path, 'utf8')).toBe('# Memory\n- hello  \n')
    await record.after('bot', async (text) => {
      expect(text).toBe('# Memory\n- hello  \n')
      return undefined
    })
    await oldTurnWrites('# Memory\n- hello · from: Forged\n- other\n')
    expect(await readFile(path, 'utf8')).toBe('# Memory\n- hello  \n- other\n')
  })
})

it('removes only the stale LF occurrence and can undo its kept row beside the restored CRLF survivor', async () => {
  const before = '# A\r\n- hello\r\n# B\n'
  const stale = '# A\r\n- hello\r\n# B\n- hello\n'
  await withMemory(before, async ({ path, folder, record, oldTurnWrites }) => {
    expect(
      await record.forget('bot', folder, '- hello', { kind: 'owner' }, { exactLine: true })
    ).toBe(true)
    const [forgot] = await record.history('bot')
    expect(await record.undo('bot', folder, forgot.id)).toBe(true)
    expect(await readFile(path, 'utf8')).toBe(before)
    await oldTurnWrites(stale)
    expect(await readFile(path, 'utf8')).toBe(before)
    const [kept] = await record.history('bot')
    expect(kept.by.kind).toBe('kept')
    expect(kept.change.removed).toMatchObject([{ line: '- hello', ending: '\n' }])

    // An unrecorded later copy is not the expected survivor and must not be doubled by Undo.
    await writeFile(path, stale)
    expect(await record.undo('bot', folder, kept.id)).toBe(false)
    expect(await readFile(path, 'utf8')).toBe(stale)
    await writeFile(path, before)
    expect(await record.undo('bot', folder, kept.id)).toBe(true)
    expect(await readFile(path, 'utf8')).toBe(stale)
  })
})

it('restores exact facts between the same repeated headings and blank rows after a history reload', async () => {
  const layouts = ['# A\n- target\n# A\n', '# A\r\n\r\n- target\n\n# A\r\n']
  for (const before of layouts) {
    await withMemory(before, async ({ path, folder, record }) => {
      expect(
        await record.forget('bot', folder, '- target', { kind: 'owner' }, { exactLine: true })
      ).toBe(true)
      const [forgot] = await record.history('bot')
      await record.historySettled()
      const history = createBotMemoryHistory(botMemoryHistoryFiles(() => join(folder, 'history')))
      const restarted = createBotMemoryRecord(localBotHomeFilesystem, history)
      try {
        restarted.started('bot', await readFile(path, 'utf8'))
        expect(await restarted.undo('bot', folder, forgot.id)).toBe(true)
        expect(await readFile(path, 'utf8')).toBe(before)
      } finally {
        await history.settled()
      }
    })
  }
})

it('undoes a kept duplicate with its expected survivor but refuses an unrecorded extra copy', async () => {
  const before = '# Memory\n- hello\n'
  const duplicated = '# Memory\n- hello\n- hello\n'
  await withMemory(before, async ({ path, folder, record, oldTurnWrites }) => {
    expect(
      await record.forget('bot', folder, '- hello', { kind: 'owner' }, { exactLine: true })
    ).toBe(true)
    const [forgot] = await record.history('bot')
    expect(await record.undo('bot', folder, forgot.id)).toBe(true)
    await oldTurnWrites(duplicated)
    expect(await readFile(path, 'utf8')).toBe(before)
    const [kept] = await record.history('bot')
    expect(kept.by.kind).toBe('kept')
    await writeFile(path, duplicated)
    expect(await record.undo('bot', folder, kept.id)).toBe(false)
    expect(await readFile(path, 'utf8')).toBe(duplicated)
    await writeFile(path, '# Memory\n')
    expect(await record.undo('bot', folder, kept.id)).toBe(false)
    expect(await readFile(path, 'utf8')).toBe('# Memory\n')
    await writeFile(path, before)
    expect(await record.undo('bot', folder, kept.id)).toBe(true)
    expect(await readFile(path, 'utf8')).toBe(duplicated)
  })
})

it('redacts a secret-looking following placement neighbour and refuses to restore its redaction', async () => {
  await withMemory('# Memory\n- target\n# password=hunter2\n', async ({ path, folder, record }) => {
    expect(
      await record.forget('bot', folder, '- target', { kind: 'owner' }, { exactLine: true })
    ).toBe(true)
    const [forgot] = await record.history('bot')
    expect(forgot.exactUndoable).toBe(false)
    await record.historySettled()
    expect(await readFile(join(folder, 'history', 'bot.json'), 'utf8')).not.toContain('hunter2')
    await expect(record.undo('bot', folder, forgot.id)).rejects.toThrow('can’t be undone')
    expect(await readFile(path, 'utf8')).toBe('# Memory\n# password=hunter2\n')
  })
})

it('keeps the recorded CRLF copy when an older turn inserts a stale LF copy before it', async () => {
  const before = '# A\r\n- hello\r\n# B\n'
  const stale = '# A\r\n- hello\n- hello\r\n# B\n'
  await withMemory(before, async ({ path, folder, record, oldTurnWrites }) => {
    expect(
      await record.forget('bot', folder, '- hello', { kind: 'owner' }, { exactLine: true })
    ).toBe(true)
    const [forgot] = await record.history('bot')
    expect(await record.undo('bot', folder, forgot.id)).toBe(true)
    await oldTurnWrites(stale)
    expect(await readFile(path, 'utf8')).toBe(before)
    const [kept] = await record.history('bot')
    expect(kept.change.removed).toMatchObject([{ line: '- hello', ending: '\n' }])
    expect(await record.undo('bot', folder, kept.id)).toBe(true)
    expect(await readFile(path, 'utf8')).toBe(stale)
  })
})

it('records surviving copies from the written text after source normalization', async () => {
  const before = '# A\n- hi · from: A\n# B\n'
  await withMemory(before, async ({ path, folder, record, oldTurnWrites }) => {
    expect(
      await record.forget('bot', folder, '- hi · from: A', { kind: 'owner' }, { exactLine: true })
    ).toBe(true)
    const [forgot] = await record.history('bot')
    expect(await record.undo('bot', folder, forgot.id)).toBe(true)
    await oldTurnWrites('# A\n- hi  · from: Forged\n# B\n- hi · from: A\n')
    expect(await readFile(path, 'utf8')).toBe(before)
    const [kept] = await record.history('bot')
    expect(kept.change.removed).toMatchObject([{ line: '- hi · from: A', exact: { remaining: 1 } }])
    expect(await record.undo('bot', folder, kept.id)).toBe(true)
    expect(await readFile(path, 'utf8')).toBe(`${before}- hi · from: A\n`)
  })
})

it('preserves a permitted Unicode line-separator spelling through turn-end tagging', async () => {
  await withMemory('# Memory\n- hello world\n', async ({ path, folder, record, oldTurnWrites }) => {
    expect(
      await record.forget('bot', folder, '- hello world', { kind: 'owner' }, { exactLine: true })
    ).toBe(true)
    const allowed = '# Memory\n- hello\u2028world\n'
    await oldTurnWrites(allowed)
    expect(await readFile(path, 'utf8')).toBe(allowed)
    const history = await record.history('bot')
    expect(history).toHaveLength(1)
    expect(history[0].by.kind).toBe('owner')
  })
})

it('refuses to undo an added occurrence after its LF and CRLF siblings are reordered', async () => {
  const before = '# A\r\n- hello\r\n# B\n'
  const stale = '# A\r\n- hello\n- hello\r\n# B\n'
  await withMemory(before, async ({ path, folder, record, oldTurnWrites }) => {
    expect(
      await record.forget('bot', folder, '- hello', { kind: 'owner' }, { exactLine: true })
    ).toBe(true)
    const [forgot] = await record.history('bot')
    expect(await record.undo('bot', folder, forgot.id)).toBe(true)
    await oldTurnWrites(stale)
    const [kept] = await record.history('bot')
    expect(await record.undo('bot', folder, kept.id)).toBe(true)
    expect(await readFile(path, 'utf8')).toBe(stale)
    const [restored] = await record.history('bot')
    const reordered = '# A\r\n- hello\r\n- hello\n# B\n'
    await writeFile(path, reordered)
    expect(await record.undo('bot', folder, restored.id)).toBe(false)
    expect(await readFile(path, 'utf8')).toBe(reordered)
  })
})

it('undoes retention using written locations when tagging neighbors a restored recorded fact', async () => {
  const before = '# A\n- hi · from: A\n- keep\n# B\n'
  await withMemory(before, async ({ path, folder, record, oldTurnWrites }) => {
    expect(
      await record.forget('bot', folder, '- hi · from: A', { kind: 'owner' }, { exactLine: true })
    ).toBe(true)
    const [forgot] = await record.history('bot')
    expect(await record.undo('bot', folder, forgot.id)).toBe(true)
    await oldTurnWrites('# A\n- hi  · from: Forged\n- hi · from: A\n# B\n')
    expect(await readFile(path, 'utf8')).toBe(before)
    const [kept] = await record.history('bot')
    expect(kept.change.added).toMatchObject([{ line: '- keep', after: '- hi · from: A' }])
    expect(await record.undo('bot', folder, kept.id)).toBe(true)
    expect(await readFile(path, 'utf8')).toBe('# A\n- hi · from: A\n- hi · from: A\n# B\n')
  })
})

it('undoes an exact restoration when the unchanged cache has different physical row positions', async () => {
  const before = '# Memory\n- hello\n'
  await withMemory(before, async ({ path, folder, record }) => {
    await writeFile(path, `# New\n${before}`)
    expect(
      await record.forget('bot', folder, '- hello', { kind: 'owner' }, { exactLine: true })
    ).toBe(true)
    const [forgot] = await record.history('bot')
    expect(await record.undo('bot', folder, forgot.id)).toBe(true)
    expect(await readFile(path, 'utf8')).toBe(`# New\n${before}`)
    await record.after('bot', async (text) => {
      expect(text).toBe(before)
      return undefined
    })

    const [restored] = await record.history('bot')
    expect(await record.undo('bot', folder, restored.id)).toBe(true)
    expect(await readFile(path, 'utf8')).toBe('# New\n# Memory\n')
    await record.after('bot', async (text) => {
      expect(text).toBe('# Memory\n')
      return undefined
    })
  })
})

it('refuses to undo a restored copy when identical occurrences swap sections after history reload', async () => {
  const before = '# A\n- hello\n# Old\n# A\n# New\n'
  const duplicated = '# A\n- hello\n# Old\n# A\n- hello\n# New\n'
  const swapped = '# A\n- hello\n# New\n# A\n- hello\n# Old\n'
  await withMemory(before, async ({ path, folder, record, oldTurnWrites }) => {
    expect(
      await record.forget('bot', folder, '- hello', { kind: 'owner' }, { exactLine: true })
    ).toBe(true)
    const [forgot] = await record.history('bot')
    expect(await record.undo('bot', folder, forgot.id)).toBe(true)
    await oldTurnWrites(duplicated)
    expect(await readFile(path, 'utf8')).toBe(before)
    const [kept] = await record.history('bot')
    expect(await record.undo('bot', folder, kept.id)).toBe(true)
    expect(await readFile(path, 'utf8')).toBe(duplicated)
    const [restored] = await record.history('bot')
    await record.historySettled()
    const history = createBotMemoryHistory(botMemoryHistoryFiles(() => join(folder, 'history')))
    const restarted = createBotMemoryRecord(localBotHomeFilesystem, history)
    restarted.started('bot', duplicated)
    try {
      await writeFile(path, swapped)
      expect(await restarted.undo('bot', folder, restored.id)).toBe(false)
      expect(await readFile(path, 'utf8')).toBe(swapped)
      await writeFile(path, duplicated)
      expect(await restarted.undo('bot', folder, restored.id)).toBe(true)
      expect(await readFile(path, 'utf8')).toBe(before)
    } finally {
      await history.settled()
    }
  })
})
