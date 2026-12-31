import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { kimiWorkspaceFolder } from '../../kimi/kimi-transcript-import'
import { botMoveChatDestination, type BotMoveChatRoots } from './bot-move-chats'
import {
  publishBotMoveChat,
  type BotMoveWrittenChat,
  unpublishBotMoveChat
} from './bot-move-chat-publish'
import { layKimiIndexLine } from './bot-move-chat-placements'

const oldHome = '/Users/a/.orca/bots/reviewer'
const newHome = '/home/b/.orca/bots/reviewer'
let folder: string
let roots: BotMoveChatRoots

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'bot-move-pi-kimi-'))
  roots = {
    claudeProjects: join(folder, 'claude'),
    grokSessions: join(folder, 'grok'),
    droidSessions: join(folder, 'droid'),
    piSessions: join(folder, 'pi', 'sessions'),
    ompSessions: join(folder, 'omp', 'sessions'),
    kimiSessions: join(folder, 'kimi', 'sessions')
  }
})

afterEach(async () => {
  await rm(folder, { recursive: true, force: true })
})

async function publish(agent: BotMoveWrittenChat['agent'], source: string, destination: string) {
  const written: BotMoveWrittenChat = { agent, temp: `${destination}.orca-move-m1`, destination }
  await publishBotMoveChat({ source, written, oldHome, newHome, owned: async () => {} })
  return written
}

describe.each(['pi', 'omp'] as const)('moving a %s chat', (agent) => {
  it('keeps its file name, files it in the new home’s folder, and points its header there', async () => {
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e'
    const fileName = `2026-12-01T10-00-00-000Z_${id}.jsonl`
    const source = join(folder, fileName)
    const header = { type: 'session', id, cwd: oldHome, timestamp: 'x' }
    const message = { type: 'message', message: { role: 'user', content: `in ${oldHome}` } }
    await writeFile(source, `${JSON.stringify(header)}\n${JSON.stringify(message)}\n`)
    const destination = botMoveChatDestination(
      { agent, providerSessionId: id, fileName },
      newHome,
      roots
    )!
    const root = agent === 'pi' ? roots.piSessions : roots.ompSessions
    expect(destination).toBe(join(root, '--home-b-.orca-bots-reviewer--', fileName))
    const written = await publish(agent, source, destination)
    const [first, second] = (await readFile(destination, 'utf8')).trimEnd().split('\n')
    expect(JSON.parse(first!)).toEqual({ ...header, cwd: newHome })
    expect(JSON.parse(second!)).toEqual(message)
    await unpublishBotMoveChat(written)
    await expect(stat(destination)).rejects.toThrow()
  })
})

describe('moving a Kimi chat', () => {
  it('files the session folder under the new home’s workspace folder and indexes it there', async () => {
    const id = 'session_abc123'
    const source = join(folder, 'source-session')
    await mkdir(join(source, 'agents', 'main'), { recursive: true })
    await writeFile(join(source, 'state.json'), JSON.stringify({ workDir: oldHome, title: 'hi' }))
    const wire = `${JSON.stringify({ type: 'user', text: `in ${oldHome}` })}\n`
    await writeFile(join(source, 'agents', 'main', 'wire.jsonl'), wire)
    const chat = {
      sessionId: 'c1',
      providerSessionId: id,
      home: true,
      agent: 'kimi' as const,
      kimiIndex: { sessionId: id, workDir: oldHome, createdAt: 5 }
    }
    const destination = botMoveChatDestination(chat, newHome, roots)!
    expect(destination).toBe(join(roots.kimiSessions, kimiWorkspaceFolder(newHome), id))
    const written = await publish('kimi', source, destination)
    expect(JSON.parse(await readFile(join(destination, 'state.json'), 'utf8'))).toEqual({
      workDir: newHome,
      title: 'hi'
    })
    expect(await readFile(join(destination, 'agents', 'main', 'wire.jsonl'), 'utf8')).toBe(wire)

    const index = join(folder, 'kimi', 'session_index.jsonl')
    await writeFile(index, `${JSON.stringify({ sessionId: 'other', workDir: '/x' })}\n`)
    await layKimiIndexLine(chat, newHome, roots)
    const lines = (await readFile(index, 'utf8'))
      .trimEnd()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(lines).toEqual([
      { sessionId: 'other', workDir: '/x' },
      { sessionId: id, workDir: newHome, createdAt: 5 }
    ])

    await unpublishBotMoveChat(written)
    await expect(stat(destination)).rejects.toThrow()
  })
})
