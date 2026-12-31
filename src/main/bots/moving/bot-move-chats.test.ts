import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  botMoveChatDestination,
  claudeTranscriptFileFor,
  rehomeClaudeTranscript,
  rehomeGrokSession
} from './bot-move-chats'
import {
  publishBotMoveChat,
  type BotMoveWrittenChat,
  unpublishBotMoveChat
} from './bot-move-chat-publish'

let folder: string

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'bot-move-chats-'))
})

afterEach(async () => {
  await rm(folder, { recursive: true, force: true })
})

describe('re-homing a Claude transcript', () => {
  it('rewrites only the recorded working folder, and files it where Claude looks for the new home', async () => {
    const oldHome = '/Users/a/.orca/bots/reviewer'
    const newHome = '/home/b/.orca/bots/reviewer'
    const source = join(folder, 'source.jsonl')
    const lines = [
      {
        type: 'user',
        cwd: oldHome,
        sessionId: 's1',
        message: { content: `look in ${oldHome}/memory` }
      },
      { type: 'assistant', cwd: '/elsewhere' },
      'not json',
      { type: 'summary' }
    ]
    await writeFile(
      source,
      lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n')
    )
    const destination = claudeTranscriptFileFor(join(folder, 'projects'), newHome, 's1')!
    expect(destination).toBe(join(folder, 'projects', '-home-b--orca-bots-reviewer', 's1.jsonl'))
    await rehomeClaudeTranscript({
      sourcePath: source,
      destinationPath: destination,
      oldHome,
      newHome
    })
    const out = (await readFile(destination, 'utf8')).trimEnd().split('\n')
    expect(out).toHaveLength(4)
    const first = JSON.parse(out[0]!)
    expect(first.cwd).toBe(newHome)
    // History naming the old home in its text stays as it was.
    expect(first.message.content).toBe(`look in ${oldHome}/memory`)
    expect(JSON.parse(out[1]!).cwd).toBe('/elsewhere')
    expect(out[2]).toBe('not json')

    await expect(
      rehomeClaudeTranscript({ sourcePath: source, destinationPath: destination, oldHome, newHome })
    ).rejects.toThrow('bot-move-transcript-exists')
  })

  it('keeps a character split across two reads whole', async () => {
    const source = join(folder, 'wide.jsonl')
    // The default read size is 64 KiB: the two bytes of "é" land on both sides of it.
    const text = `${'a'.repeat(64 * 1024 - 1)}é\n`
    await writeFile(source, text)
    const destination = join(folder, 'out', 'wide.jsonl')
    await rehomeClaudeTranscript({
      sourcePath: source,
      destinationPath: destination,
      oldHome: '/x',
      newHome: '/y'
    })
    expect(await readFile(destination, 'utf8')).toBe(text)
  })

  it('files a Droid transcript in the new home’s folder, its session start pointing there', async () => {
    const oldHome = '/Users/a/.orca/bots/reviewer'
    const newHome = '/home/b/.orca/bots/reviewer'
    const source = join(folder, 'droid-source.jsonl')
    const start = { type: 'session_start', id: 'd1', title: 'hi', cwd: oldHome }
    const message = { type: 'message', message: { role: 'user', content: `in ${oldHome}` } }
    await writeFile(source, `${JSON.stringify(start)}\n${JSON.stringify(message)}\n`)
    const roots = {
      claudeProjects: join(folder, 'claude'),
      grokSessions: join(folder, 'grok'),
      droidSessions: join(folder, 'droid'),
      piSessions: join(folder, 'pi'),
      ompSessions: join(folder, 'omp'),
      kimiSessions: join(folder, 'kimi')
    }
    const destination = botMoveChatDestination(
      { agent: 'droid', providerSessionId: 'd1' },
      newHome,
      roots
    )!
    expect(destination).toBe(join(folder, 'droid', '-home-b-.orca-bots-reviewer', 'd1.jsonl'))
    const written: BotMoveWrittenChat = {
      agent: 'droid',
      temp: `${destination}.orca-move-m1`,
      destination
    }
    await publishBotMoveChat({ source, written, oldHome, newHome, owned: async () => {} })
    const [first, second] = (await readFile(destination, 'utf8')).trimEnd().split('\n')
    expect(JSON.parse(first!)).toEqual({ ...start, cwd: newHome })
    expect(JSON.parse(second!)).toEqual(message)
    expect(
      botMoveChatDestination(
        { agent: 'droid', providerSessionId: 'd1' },
        `/${'x'.repeat(300)}`,
        roots
      )
    ).toBeNull()
    await unpublishBotMoveChat(written)
    await expect(stat(destination)).rejects.toThrow()
  })

  it('files a Grok session under the new home, its summary pointing there, the rest as it was', async () => {
    const oldHome = '/Users/a/.orca/bots/reviewer'
    const newHome = '/home/b/.orca/bots/reviewer'
    const source = join(folder, 'session')
    await mkdir(join(source, 'notes'), { recursive: true })
    const history = `${JSON.stringify({ role: 'user', text: `look in ${oldHome}` })}\n`
    await writeFile(join(source, 'chat_history.jsonl'), history)
    await writeFile(
      join(source, 'summary.json'),
      JSON.stringify({ info: { id: 's1', cwd: oldHome } })
    )
    await writeFile(join(source, 'notes', 'todo.md'), '- pack\n')
    const destination = botMoveChatDestination(
      { agent: 'grok', providerSessionId: 's1' },
      newHome,
      {
        claudeProjects: join(folder, 'claude'),
        grokSessions: join(folder, 'grok'),
        droidSessions: join(folder, 'droid'),
        piSessions: join(folder, 'pi'),
        ompSessions: join(folder, 'omp'),
        kimiSessions: join(folder, 'kimi')
      }
    )!
    expect(destination).toBe(join(folder, 'grok', encodeURIComponent(newHome), 's1'))
    await rehomeGrokSession({ sourceFolder: source, destination, oldHome, newHome })
    expect(JSON.parse(await readFile(join(destination, 'summary.json'), 'utf8')).info).toEqual({
      id: 's1',
      cwd: newHome
    })
    expect(await readFile(join(destination, 'chat_history.jsonl'), 'utf8')).toBe(history)
    expect(await readFile(join(destination, 'notes', 'todo.md'), 'utf8')).toBe('- pack\n')
    await expect(
      rehomeGrokSession({ sourceFolder: source, destination, oldHome, newHome })
    ).rejects.toThrow('bot-move-transcript-exists')
  })

  it('publishes only where nothing is, and takes back only what it published', async () => {
    const source = join(folder, 'source.jsonl')
    await writeFile(source, `${JSON.stringify({ cwd: '/a' })}\n`)
    const session = join(folder, 'session')
    await mkdir(session, { recursive: true })
    await writeFile(join(session, 'chat_history.jsonl'), 'x\n')
    const chat = (agent: 'claude' | 'grok', destination: string): BotMoveWrittenChat => ({
      agent,
      temp: `${destination}.orca-move-m`,
      destination
    })
    const publish = (written: BotMoveWrittenChat) =>
      publishBotMoveChat({
        source: written.agent === 'claude' ? source : session,
        written,
        oldHome: '/a',
        newHome: '/b',
        owned: async () => {}
      })
    for (const agent of ['claude', 'grok'] as const) {
      // An existing destination, even an empty one, is refused and left as it was.
      const taken = join(folder, `${agent}-taken`)
      await (agent === 'claude' ? writeFile(taken, '') : mkdir(taken))
      const refused = chat(agent, taken)
      await expect(publish(refused)).rejects.toThrow('bot-move-transcript-exists')
      await unpublishBotMoveChat(refused)
      expect(await stat(taken)).toBeTruthy()
      await expect(stat(refused.temp)).rejects.toThrow()

      // Published and still the move's own: taken back whole.
      const free = join(folder, `${agent}-free`)
      const mine = chat(agent, free)
      await publish(mine)
      await unpublishBotMoveChat(mine)
      await expect(stat(free)).rejects.toThrow()
    }

    // An existing transcript with the very bytes the move would write is still not the move's.
    const twin = join(folder, 'claude-twin')
    await writeFile(twin, `${JSON.stringify({ cwd: '/b' })}\n`)
    const twinChat = chat('claude', twin)
    await expect(publish(twinChat)).rejects.toThrow('bot-move-transcript-exists')
    await unpublishBotMoveChat(twinChat)
    expect(await readFile(twin, 'utf8')).toBe(`${JSON.stringify({ cwd: '/b' })}\n`)

    // A crash between placing and recording: undo knows the move's own by the file still in `temp`,
    // so the next unpack finds its place free. Another's file beside it stays.
    for (const agent of ['claude', 'grok'] as const) {
      const crashed = chat(agent, join(folder, `${agent}-crashed`))
      let saved = JSON.stringify(crashed)
      await expect(
        publishBotMoveChat({
          source: agent === 'claude' ? source : session,
          written: crashed,
          oldHome: '/a',
          newHome: '/b',
          owned: async () => {
            if (Object.keys(crashed.placed ?? {}).length > 0) {
              throw new Error('crash')
            }
            saved = JSON.stringify(crashed)
          }
        })
      ).rejects.toThrow('crash')
      expect(await stat(crashed.destination)).toBeTruthy()
      const restored: BotMoveWrittenChat = JSON.parse(saved)
      expect(Object.keys(restored.placed ?? {})).toEqual([])
      await unpublishBotMoveChat(restored)
      await expect(stat(crashed.destination)).rejects.toThrow()
      await expect(stat(crashed.temp)).rejects.toThrow()
      await publish(restored)
      await unpublishBotMoveChat(restored)
    }

    // A file that can't be moved aside (here a folder that refuses writes) fails undo, to run again.
    // POSIX permissions only, and not as root, who can write anywhere.
    const enforcesModes = process.platform !== 'win32' && process.getuid?.() !== 0
    const locked = join(folder, 'locked')
    await mkdir(locked)
    const lockedChat = chat('claude', join(locked, 't.jsonl'))
    await publish(lockedChat)
    if (enforcesModes) {
      await chmod(locked, 0o500)
      try {
        await expect(unpublishBotMoveChat(lockedChat)).rejects.toThrow()
      } finally {
        await chmod(locked, 0o700)
      }
    }
    await unpublishBotMoveChat(lockedChat)
    await expect(stat(lockedChat.destination)).rejects.toThrow()

    // A transcript replaced after publishing (its inode may even be reused) is someone else's.
    const replaced = join(folder, 'claude-replaced')
    const claudeChat = chat('claude', replaced)
    await publish(claudeChat)
    await rm(replaced)
    await writeFile(replaced, 'theirs')
    await unpublishBotMoveChat(claudeChat)
    expect(await readFile(replaced, 'utf8')).toBe('theirs')

    // A session file another rewrote, or added, stays, and so does the folder holding it.
    const shared = join(folder, 'grok-shared')
    const grokChat = chat('grok', shared)
    await publish(grokChat)
    await writeFile(join(shared, 'chat_history.jsonl'), 'rewritten')
    await writeFile(join(shared, 'theirs.txt'), 'theirs')
    await unpublishBotMoveChat(grokChat)
    expect(await readFile(join(shared, 'chat_history.jsonl'), 'utf8')).toBe('rewritten')
    expect(await readFile(join(shared, 'theirs.txt'), 'utf8')).toBe('theirs')
  })
})
