import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { getDiskBaselineSignature } from '../../shared/file-write/disk-baseline-signature'
import { localBotHomeFilesystem } from './bot-home'
import { botMemoryHistoryFiles, createBotMemoryHistory } from './bot-memory-history'
import { createBotMemoryRecord } from './bot-memory-record'
import { writeLocalTextFileWithDiskPrecondition } from '../filesystem/local-file-io/local-disk-write-precondition'
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import { createBotTurnContext } from './bot-turn-context'
import { HELD_BOT_RULES, TAKEN } from './bot-turn-rules.test-fixture'

const TARGET = '- 2026-12-01 deploys  at noon · from: Slack, Dana'
const BEFORE =
  '# Memory\r\n' +
  '- 2026-12-01 deploys  at noon · from: Slack, Dana\r\n' +
  '- 2026-12-02 deploys  at noon · from: Slack, Dana\n' +
  '* 2026-12-01 deploys  at noon · from: Slack, Dana\r\n' +
  '- 2026-12-01 deploys at noon · from: Slack, Dana\r\n' +
  '- 2026-12-01 deploys  at noon · from: Slack, Lee\r\n' +
  '- 2026-12-01 deploys  at noon · from: Slack, Dana\n' +
  '```md\n- 2026-12-01 deploys  at noon · from: Slack, Dana\r\n```\n'
const AFTER =
  '# Memory\r\n' +
  '- 2026-12-02 deploys  at noon · from: Slack, Dana\n' +
  '* 2026-12-01 deploys  at noon · from: Slack, Dana\r\n' +
  '- 2026-12-01 deploys at noon · from: Slack, Dana\r\n' +
  '- 2026-12-01 deploys  at noon · from: Slack, Lee\r\n' +
  '```md\n- 2026-12-01 deploys  at noon · from: Slack, Dana\r\n```\n'

it('refuses lossy exact writes without changing bytes or history, while keeping literal replacement characters writable', async () => {
  const folder = await mkdtemp(join(process.cwd(), '.memory-exact-utf8-'))
  const history = createBotMemoryHistory(botMemoryHistoryFiles(() => join(folder, 'history')))
  const record = createBotMemoryRecord(localBotHomeFilesystem, history)
  const path = join(folder, 'MEMORY.md')
  const invalid = Buffer.concat([
    Buffer.from('# Memory\n- target\n# Notes '),
    Buffer.from([0xff, 10])
  ])
  const valid = invalid.toString('utf8')
  try {
    await writeFile(path, invalid)
    record.started('bot', valid)
    await expect(
      record.forget('bot', folder, '- target', { kind: 'owner' }, { exactLine: true })
    ).rejects.toThrow('UTF-8')
    expect(await readFile(path)).toEqual(invalid)
    expect(record.version('bot')).toBe(0)
    expect(await record.history('bot')).toEqual([])

    await writeFile(path, valid)
    expect(
      await record.forget('bot', folder, '- target', { kind: 'owner' }, { exactLine: true })
    ).toBe(true)
    expect(await readFile(path, 'utf8')).toBe('# Memory\n# Notes \ufffd\n')
    const [forgot] = await record.history('bot')
    expect(await record.undo('bot', folder, forgot.id)).toBe(true)
    expect(await readFile(path)).toEqual(Buffer.from(valid))
  } finally {
    await history.settled()
    await rm(folder, { recursive: true, force: true })
  }
})

it('forgets only exact fact copies, then restores their history after restart without touching siblings', async () => {
  const folder = await mkdtemp(join(process.cwd(), '.memory-exact-'))
  const historyFolder = join(folder, 'history')
  const io = botMemoryHistoryFiles(() => historyFolder)
  const history = createBotMemoryHistory(io)
  const restartedHistory = createBotMemoryHistory(io)
  try {
    const path = join(folder, 'MEMORY.md')
    const record = createBotMemoryRecord(localBotHomeFilesystem, history)
    await writeFile(path, BEFORE)
    // The record has a stale extra copy; history must describe only what was actually on disk.
    record.started('bot', `${BEFORE}${TARGET}\n`)
    expect(await record.forget('bot', folder, TARGET, { kind: 'owner' }, { exactLine: true })).toBe(
      true
    )
    expect(await readFile(path, 'utf8')).toBe(AFTER)
    await record.after('bot', async (text) => {
      expect(text).toBe(AFTER)
      return undefined
    })
    const [forgot] = await history.list('bot')
    expect(forgot.change.removed).toMatchObject([
      { line: TARGET, after: '# Memory', ending: '\r\n', exact: { occurrence: 0, remaining: 0 } },
      {
        line: TARGET,
        after: '- 2026-12-01 deploys  at noon · from: Slack, Lee',
        ending: '\n',
        exact: { occurrence: 1, remaining: 0 }
      }
    ])
    await history.settled()
    expect(JSON.parse(await readFile(join(historyFolder, 'bot.json'), 'utf8'))).toMatchObject([
      { undoable: false, exactUndoable: true, change: { match: 'exact-line' } }
    ])

    const reopened = createBotMemoryRecord(localBotHomeFilesystem, restartedHistory)
    reopened.started('bot', AFTER)
    expect(await reopened.undo('bot', folder, forgot.id)).toBe(true)
    expect(await readFile(path, 'utf8')).toBe(BEFORE)
    expect(await reopened.undo('bot', folder, forgot.id)).toBe(false)
    expect(await readFile(path, 'utf8')).toBe(BEFORE)

    expect(
      await reopened.forget('bot', folder, TARGET, { kind: 'owner' }, { exactLine: true })
    ).toBe(true)
    const [second] = await reopened.history('bot')
    expect(await reopened.forget('bot', folder, 'deploys at noon', { kind: 'owner' })).toBe(true)
    const afterBroadForget = await readFile(path, 'utf8')
    expect(await reopened.undo('bot', folder, second.id)).toBe(false)
    expect(await readFile(path, 'utf8')).toBe(afterBroadForget)
    await reopened.historySettled()
  } finally {
    await Promise.all([history.settled(), restartedHistory.settled()])
    await rm(folder, { recursive: true, force: true })
  }
})

it('records nothing without its own changed write, including missing files, read errors and an identical CAS result', async () => {
  const folder = await mkdtemp(join(process.cwd(), '.memory-exact-'))
  const history = createBotMemoryHistory(botMemoryHistoryFiles(() => join(folder, 'history')))
  try {
    const record = createBotMemoryRecord(localBotHomeFilesystem, history)
    const missing = join(folder, 'missing')
    await mkdir(missing)
    record.started('missing', `${TARGET}\n`)
    expect(
      await record.forget('missing', missing, TARGET, { kind: 'owner' }, { exactLine: true })
    ).toBe(false)
    await expect(stat(join(missing, 'MEMORY.md'))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(record.version('missing')).toBe(0)
    expect(await history.list('missing')).toEqual([])

    const unreadable = join(folder, 'unreadable')
    await mkdir(join(unreadable, 'MEMORY.md'), { recursive: true })
    await expect(
      record.forget('unreadable', unreadable, TARGET, { kind: 'owner' }, { exactLine: true })
    ).rejects.toMatchObject({ code: 'EISDIR' })
    expect(await history.list('unreadable')).toEqual([])

    const path = join(folder, 'MEMORY.md')
    await writeFile(path, BEFORE)
    let race = true
    const raced = createBotMemoryRecord(
      {
        ...localBotHomeFilesystem,
        readText: async (file, options) => {
          const read = await localBotHomeFilesystem.readText(file, options)
          if (race && file === path) {
            race = false
            // A real cooperating writer saves the desired text after our snapshot was read.
            await writeLocalTextFileWithDiskPrecondition(path, AFTER, {
              expectedSignature: getDiskBaselineSignature(BEFORE)
            })
          }
          return read
        }
      },
      history
    )
    raced.started('raced', BEFORE)
    expect(
      await raced.forget('raced', folder, TARGET, { kind: 'owner' }, { exactLine: true })
    ).toBe(false)
    expect(await readFile(path, 'utf8')).toBe(AFTER)
    expect(raced.version('raced')).toBe(0)
    expect(await history.list('raced')).toEqual([])
    await raced.after('raced', async (text) => {
      expect(text).toBe(BEFORE)
      return undefined
    })
    await history.settled()
  } finally {
    await history.settled()
    await rm(folder, { recursive: true, force: true })
  }
})

it('keeps exact copies out of an older turn without removing siblings or later recorded and new-turn additions', async () => {
  const folder = await mkdtemp(join(process.cwd(), '.memory-exact-turn-'))
  const history = createBotMemoryHistory(botMemoryHistoryFiles(() => join(folder, 'history')))
  const before =
    '# Memory\n' +
    '- 2026-12-01 deploys  at noon · from: Slack, Dana\n' +
    '- 2026-12-01 deploys at noon · from: Slack, Dana\n' +
    '- 2026-12-02 deploys  at noon · from: Slack, Dana\n' +
    '- 2026-12-01 deploys  at noon · from: Slack, Dana\n'
  const after =
    '# Memory\n' +
    '- 2026-12-01 deploys at noon · from: Slack, Dana\n' +
    '- 2026-12-02 deploys  at noon · from: Slack, Dana\n'
  try {
    const path = join(folder, 'MEMORY.md')
    await writeFile(path, before)
    const record = createBotMemoryRecord(localBotHomeFilesystem, history)
    // File-only removals must still advance the version: the cached text already lacks them.
    record.started('bot', after)
    const context = createBotTurnContext(
      localBotHomeFilesystem,
      undefined,
      undefined,
      undefined,
      record
    )
    context.launched(
      'chat',
      'bot',
      folder,
      { soul: '', memory: before },
      true,
      HELD_BOT_RULES,
      false
    )
    const message: AgentJournalMessageItem = {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'update memory' }]
    }
    const start = async () => {
      context.handedOver?.('chat', message)
      const plan = await context.plan('chat', message)
      plan?.given(TAKEN)
    }
    const journal: AgentJournalRenderItem[] = []
    const end = async () => {
      journal.push({
        itemId: `write-${journal.length}`,
        revision: 1,
        sequence: journal.length + 1,
        observedAt: 1,
        body: {
          kind: 'tool-call',
          name: 'Write',
          input: { file_path: path, content: before },
          state: 'completed'
        }
      })
      context.turnEnded?.(
        'chat',
        'turn',
        async () => ({ items: journal, openerIds: new Map() }),
        async () => {}
      )
      await record.after('bot', async () => undefined)
    }
    await start()
    expect(await record.forget('bot', folder, TARGET, { kind: 'owner' }, { exactLine: true })).toBe(
      true
    )
    expect(record.version('bot')).toBe(1)
    const [forgot] = await record.history('bot')
    await writeFile(path, before)
    await end()
    expect(await readFile(path, 'utf8')).toBe(after)
    expect((await record.history('bot'))[0].by.kind).toBe('kept')

    // Keeping a stale copy out is not a later edit that blocks Undo of the actual removal.
    expect(await record.undo('bot', folder, forgot.id)).toBe(true)
    expect(await readFile(path, 'utf8')).toBe(before)
    await writeFile(path, before)
    await end()
    expect(await readFile(path, 'utf8')).toBe(before)

    expect(await record.forget('bot', folder, TARGET, { kind: 'owner' }, { exactLine: true })).toBe(
      true
    )
    await start()
    await writeFile(path, before)
    await end()
    expect(await readFile(path, 'utf8')).toBe(before)
  } finally {
    await history.settled()
    await rm(folder, { recursive: true, force: true })
  }
})
