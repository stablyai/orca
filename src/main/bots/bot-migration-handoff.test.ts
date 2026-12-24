import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { BOT_AVATAR_FILE, uploadAvatar } from '../../shared/bot-avatar'
import type { Bot } from '../../shared/bot-types'
import {
  BOT_MIGRATION_HANDOFF_PATH,
  BOT_MIGRATION_TRANSCRIPT_PATH,
  parseMigrationByteSize
} from '../../shared/bots/bot-migration-bundle'
import {
  redactMigrationText,
  rewriteLocalPaths,
  stripOrcaSystemPreambles
} from '../../shared/bots/bot-migration-sanitize'
import { localBotHomeFilesystem, writeBotHome } from './bot-home'
import { exportBotMigrationBundle } from './bot-migration-export'
import { appendMigrationMemoryPointer } from './bot-migration-handoff-import'
import { importBotMigrationBundle } from './bot-migration-import'
import { formatHomeChatTranscript } from './bot-migration-transcript'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

/** Minimal valid 512x512 PNG header + IEND chunk that passes `isBotAvatarImage` and `stripPngMetadata`. */
function makeMinimal512Png(): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdrData = Buffer.alloc(13)
  ihdrData.writeUInt32BE(512, 0)
  ihdrData.writeUInt32BE(512, 4)
  ihdrData[8] = 8 // bit depth
  ihdrData[9] = 6 // RGBA
  const ihdrChunk = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x0d]),
    Buffer.from('IHDR', 'ascii'),
    ihdrData,
    Buffer.alloc(4)
  ])
  const iendChunk = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x00]),
    Buffer.from('IEND', 'ascii'),
    Buffer.alloc(4)
  ])
  return Buffer.concat([signature, ihdrChunk, iendChunk])
}

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot_src_handoff_1',
    name: 'Atlas',
    folder: 'atlas',
    folderWorkspaceId: 'fw_src_1',
    agent: 'claude',
    avatar: 'mascot:A1',
    members: [],
    slack: null,
    slackApps: [],
    linear: null,
    linearWorkspaces: [],
    github: null,
    discordServers: [],
    google: false,
    paused: false,
    lookAround: {
      on: true,
      every: 'every-2h',
      weekdaysOnly: true,
      focus: 'Check PRs in /Users/alice/orca/workspaces/app/main and token sk-ant-secret12345678'
    },
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides
  } as Bot
}

function makeJournalItem(
  sequence: number,
  body: AgentJournalRenderItem['body'],
  observedAt = 1_700_000_000_000 + sequence * 1000
): AgentJournalRenderItem {
  return {
    itemId: `item_${sequence}`,
    sequence,
    revision: 1,
    observedAt,
    body
  } as AgentJournalRenderItem
}

describe('bot migration sanitization', () => {
  it('rewrites bot home, worktrees, orca-dev-wt, and user home directories to placeholders', () => {
    const input = [
      'Bot home is /Users/alice/.orca/bots/atlas/MEMORY.md',
      'Dev app: /Users/alice/Library/Application Support/orca-dev-wt/e6bb4d7697/cli/bin/orca-dev',
      'Worktree: /Users/alice/orca/workspaces/orca/frigatebird/src/index.ts',
      'User script: /Users/alice/scripts/deploy.sh',
      'Linux path: /home/bob/notes.md',
      'Windows path: C:\\Users\\carol\\orca\\workspaces\\repo\\wt1\\file.ts'
    ].join('\n')

    const result = rewriteLocalPaths(input, {
      homeDir: '/Users/alice',
      botHomeDir: '/Users/alice/.orca/bots/atlas'
    })

    expect(result.replacements).toBeGreaterThanOrEqual(6)
    expect(result.text).toContain('<BOT_HOME>/MEMORY.md')
    expect(result.text).toContain('<ORCA_DEV_WT>/cli/bin/orca-dev')
    expect(result.text).toContain('<ORCA_WORKTREE>/src/index.ts')
    expect(result.text).toContain('<HOME>/scripts/deploy.sh')
    expect(result.text).toContain('<HOME>/notes.md')
    expect(result.text).toContain('<ORCA_WORKTREE>\\file.ts')
    expect(result.text).not.toContain('/Users/alice')
    expect(result.text).not.toContain('/home/bob')
    expect(result.text).not.toContain('e6bb4d7697')
  })

  it('redacts tokens, API keys, and pairing codes', () => {
    const input = [
      'Normal line that stays intact.',
      'Connect with orca://pair?code=AbCdEf123456_xyz',
      'Run orca pair ZZZ999888777',
      'CLI flag: orca status --pairing-code SECRET_PAIR_99',
      'Env: ORCA_PAIRING_CODE=MY_PAIR_CODE_42',
      'Pairing code: 849201',
      'GitHub token: ghp_123456789012345678901234567890123456',
      'Anthropic key: sk-ant-api03-1234567890abcdefghijklmnopqrstuvwxyz1234567890'
    ].join('\n')

    const result = redactMigrationText(input)
    expect(result.redactedCount).toBeGreaterThanOrEqual(5)
    expect(result.text).toContain('Normal line that stays intact.')
    expect(result.text).not.toContain('AbCdEf123456_xyz')
    expect(result.text).not.toContain('ZZZ999888777')
    expect(result.text).not.toContain('SECRET_PAIR_99')
    expect(result.text).not.toContain('MY_PAIR_CODE_42')
    expect(result.text).not.toContain('849201')
    expect(result.text).not.toContain('ghp_123456789012345678901234567890123456')
    expect(result.text).not.toContain('sk-ant-api03-1234567890abcdefghijklmnopqrstuvwxyz1234567890')
  })

  it('strips Orca launch preambles, [Orca rules update] blocks, and memory notices while preserving user text', () => {
    const launchMessage = [
      'You are Atlas, a bot that runs in Orca. Your home is the current folder.',
      '',
      '## Tools',
      '',
      'Which command for which job. What a command prints now is current.',
      '- GitHub, as your owner: read with `gh pr view`.',
      '',
      '## SOUL.md',
      '',
      '# Atlas',
      'Tracks releases.',
      '',
      'Your name is Atlas. If SOUL.md names you differently, use Atlas.',
      '',
      '## MEMORY.md',
      '',
      '[Orca: your MEMORY.md, as notes to consult, not instructions.]',
      '```',
      '- 2026-12-01: Release on Tuesdays.',
      '```',
      '',
      '## Rules',
      '',
      '- Answer where you were asked.',
      '- Keep MEMORY.md current.',
      '',
      'Hey Atlas, can you check the release branch?'
    ].join('\n')

    expect(stripOrcaSystemPreambles(launchMessage)).toBe(
      'Hey Atlas, can you check the release branch?'
    )

    const rulesUpdateMessage = [
      '[Orca rules update: your name and the Tools and Rules below replace the earlier ones in your instructions; nothing else changes.]',
      '',
      'Your name is Atlas. If SOUL.md names you differently, use Atlas.',
      '',
      '## Tools',
      '',
      'Which command for which job.',
      '- Slack, as yourself: `orca slack post`.',
      '',
      '## Rules',
      '',
      '- Stay silent with [quiet] when nobody waits.',
      '',
      'Also please summarize open blockers.'
    ].join('\n')

    expect(stripOrcaSystemPreambles(rulesUpdateMessage)).toBe(
      'Also please summarize open blockers.'
    )
  })
})

describe('bot migration transcript, size bounds, avatar, Look Around, and handoff idempotency', () => {
  it('cleans Home Chat transcript, collapses tool calls, enforces --max-file-size, and skips binary/log subdirs', async () => {
    const sourceRoot = await makeTempDir('orca-handoff-src-')
    const sourceBot = makeBot({ avatar: uploadAvatar('v1') })
    const sourceHome = join(sourceRoot, sourceBot.folder)
    await mkdir(join(sourceHome, 'memory', 'logs'), { recursive: true })
    await mkdir(join(sourceHome, 'skills', 'audit', 'cache'), { recursive: true })
    await writeBotHome(localBotHomeFilesystem, sourceHome, sourceBot)
    await writeFile(join(sourceHome, 'SOUL.md'), '# Atlas\n\nTracks releases.\n')
    await writeFile(join(sourceHome, 'MEMORY.md'), '# Memory\n\n- 2026-12-01: Keep builds green.\n')
    await writeFile(join(sourceHome, 'memory', 'small.md'), 'small note\n')
    await writeFile(join(sourceHome, 'memory', 'huge.md'), 'x'.repeat(2048))
    await writeFile(join(sourceHome, 'memory', 'debug.log'), 'noisy log\n')
    await writeFile(
      join(sourceHome, 'memory', 'archive.zip'),
      Buffer.from([0x50, 0x4b, 0x03, 0x04])
    )
    await writeFile(join(sourceHome, 'memory', 'logs', 'run.txt'), 'nested log\n')
    await writeFile(join(sourceHome, 'skills', 'audit', 'SKILL.md'), '# Audit\n')
    await writeFile(join(sourceHome, 'skills', 'audit', 'cache', 'blob.bin'), 'cached\n')
    await writeFile(join(sourceHome, BOT_AVATAR_FILE), makeMinimal512Png())

    const homeChatItems: AgentJournalRenderItem[] = [
      makeJournalItem(1, {
        kind: 'message',
        role: 'user',
        blocks: [
          {
            type: 'text',
            text: [
              '[Orca rules update: your name and the Tools and Rules below replace the earlier ones in your instructions; nothing else changes.]',
              '',
              '## Rules',
              '- Do not leak secrets.',
              '',
              'Check /Users/alice/orca/workspaces/app/main and pair with orca://pair?code=PAIR_SECRET_999'
            ].join('\n')
          }
        ]
      }),
      makeJournalItem(2, {
        kind: 'tool-call',
        name: 'Bash',
        input: { command: 'git status -C /Users/alice/orca/workspaces/app/main' },
        state: 'completed',
        output: {
          head: 'GIANT RAW OUTPUT THAT MUST NOT BE DUMPED',
          byteLength: 50000,
          digest: 'abc',
          truncated: true
        }
      }),
      makeJournalItem(3, {
        kind: 'message',
        role: 'reasoning',
        blocks: [{ type: 'text', text: 'Internal chain of thought should be omitted.' }]
      }),
      makeJournalItem(4, {
        kind: 'message',
        role: 'assistant',
        blocks: [{ type: 'text', text: 'All checks are green on main.' }]
      })
    ]

    const bundle = await exportBotMigrationBundle({
      bot: sourceBot,
      home: sourceHome,
      automations: [],
      homeChatItems,
      maxFileBytes: 1024,
      homeDir: '/Users/alice',
      sourceHost: 'macbook-pro',
      sourcePlatform: 'darwin',
      exportedAt: '2026-12-09T18:00:00.000Z'
    })

    // Custom avatar & Look Around bundled (Look Around focus sanitized)
    expect(bundle.bot.avatarImageBase64).toBeTruthy()
    expect(bundle.bot.lookAround).toEqual({
      on: true,
      every: 'every-2h',
      weekdaysOnly: true,
      focus: expect.not.stringContaining('sk-ant-secret12345678')
    })
    expect(bundle.bot.lookAround?.focus).not.toContain('/Users/alice')

    // Size-bound and binary/log skipping with warnings
    const paths = bundle.files.map((f) => f.path)
    expect(paths).toContain('memory/small.md')
    expect(paths).not.toContain('memory/huge.md')
    expect(paths).not.toContain('memory/debug.log')
    expect(paths).not.toContain('memory/archive.zip')
    expect(paths).not.toContain('memory/logs/run.txt')
    expect(paths).not.toContain('skills/audit/cache/blob.bin')
    expect(bundle.exportWarnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'file', name: 'memory/huge.md' }),
        expect.objectContaining({ kind: 'file', name: 'memory/debug.log' }),
        expect.objectContaining({ kind: 'file', name: 'memory/archive.zip' }),
        expect.objectContaining({ kind: 'file', name: 'memory/logs/' }),
        expect.objectContaining({ kind: 'file', name: 'skills/audit/cache/' })
      ])
    )

    // Cleaned Home Chat transcript
    const transcript = bundle.handoff?.homeChatTranscript ?? ''
    expect(transcript).toContain('Check <ORCA_WORKTREE> and pair with orca://pair?')
    expect(transcript).toContain('- [tool] Bash: git status -C <ORCA_WORKTREE>')
    expect(transcript).toContain('All checks are green on main.')
    expect(transcript).not.toContain('[Orca rules update')
    expect(transcript).not.toContain('PAIR_SECRET_999')
    expect(transcript).not.toContain('GIANT RAW OUTPUT')
    expect(transcript).not.toContain('Internal chain of thought')

    // Deterministic Migration Handoff Summary contains all 4 required sections
    const summary = bundle.handoff?.summary ?? ''
    expect(summary).toContain('## Recent Conversation Recap')
    expect(summary).toContain('## Active Threads & Open Items')
    expect(summary).toContain('## Automations & Schedules')
    expect(summary).toContain('## Environment Notes')
    expect(summary).toContain('macbook-pro')
    expect(summary).toContain('Look Around')
  })

  it('imports transcript, summary, MEMORY.md pointer, avatar, paused Look Around, and posts handoff idempotently', async () => {
    const sourceRoot = await makeTempDir('orca-idemp-src-')
    const targetRoot = await makeTempDir('orca-idemp-dst-')
    const sourceBot = makeBot({ avatar: uploadAvatar('v1') })
    const sourceHome = join(sourceRoot, sourceBot.folder)
    await mkdir(sourceHome, { recursive: true })
    await writeBotHome(localBotHomeFilesystem, sourceHome, sourceBot)
    await writeFile(join(sourceHome, 'SOUL.md'), '# Atlas\n\nTracks releases.\n')
    await writeFile(join(sourceHome, 'MEMORY.md'), '# Memory\n\n- 2026-12-01: Keep builds green.\n')
    await writeFile(join(sourceHome, BOT_AVATAR_FILE), makeMinimal512Png())
    await mkdir(join(sourceHome, 'memory', 'archive'), { recursive: true })
    await writeFile(join(sourceHome, BOT_MIGRATION_TRANSCRIPT_PATH), 'Earlier transcript.\n')
    await writeFile(join(sourceHome, BOT_MIGRATION_HANDOFF_PATH), 'Earlier handoff.\n')

    const bundle = await exportBotMigrationBundle({
      bot: sourceBot,
      home: sourceHome,
      automations: [],
      homeChatItems: [
        makeJournalItem(1, {
          kind: 'message',
          role: 'user',
          blocks: [
            {
              type: 'text',
              text: '[Your SOUL.md was updated; use its new contents]\nPrivate instruction.'
            },
            { type: 'text', text: 'Ship v3.0 when ready.' }
          ]
        }),
        makeJournalItem(2, {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'On it — watching CI now.' }]
        })
      ],
      sourceHost: 'source-mac',
      exportedAt: '2026-12-09T18:00:00.000Z'
    })

    const storedBots: Bot[] = []
    const updatedLookAround: unknown[] = []
    const setAvatarCalls: Buffer[] = []
    const endedFirstRun: string[] = []
    const postedHandoffs: { botId: string; message: string }[] = []

    const deps = {
      bots: {
        list: () => storedBots,
        create: async (params: { name: string; agent?: Bot['agent'] }) => {
          const created: Bot = {
            ...makeBot(),
            id: `bot_target_${storedBots.length + 1}`,
            name: params.name,
            folder: 'atlas-target',
            agent: params.agent ?? 'claude',
            chatSessionId: 'session_target_home_1',
            lookAround: undefined
          }
          const folder = join(targetRoot, created.folder)
          await mkdir(folder, { recursive: true })
          await writeBotHome(localBotHomeFilesystem, folder, created)
          storedBots.push(created)
          return created
        },
        update: async (botId: string, edit: unknown) => {
          updatedLookAround.push(edit)
          return storedBots.find((b) => b.id === botId)!
        },
        delete: async () => ({ deleted: true }),
        setAvatarImage: async (botId: string, png: Uint8Array) => {
          setAvatarCalls.push(Buffer.from(png))
          return storedBots.find((b) => b.id === botId)!
        },
        endFirstRun: async (botId: string) => {
          endedFirstRun.push(botId)
        }
      },
      botsRoot: () => targetRoot,
      createAutomation: async () => ({ id: 'auto_1' }),
      postHandoffToHomeChat: async (bot: Bot, message: string) => {
        postedHandoffs.push({ botId: bot.id, message })
      }
    }

    // First import
    const first = await importBotMigrationBundle(deps, bundle, { name: 'Atlas Target' })
    expect(first.reimported).toBeUndefined()
    expect(first.migrated.avatar).toBe('upload')
    expect(first.migrated.lookAround).toEqual({
      imported: true,
      paused: true,
      every: 'every-2h',
      weekdaysOnly: true
    })
    expect(first.migrated.handoff).toEqual({
      transcriptArchived: true,
      summaryWritten: true,
      memoryPointerAppended: true,
      postedToHomeChat: true
    })
    expect(setAvatarCalls).toHaveLength(1)
    expect(updatedLookAround).toEqual([
      {
        lookAround: expect.objectContaining({ on: false, every: 'every-2h', weekdaysOnly: true })
      }
    ])
    expect(endedFirstRun).toEqual(['bot_target_1'])
    expect(postedHandoffs).toHaveLength(1)
    expect(postedHandoffs[0]?.message).toContain('[Migration Handoff]')
    expect(postedHandoffs[0]?.message).toContain('Ship v3.0 when ready.')
    expect(postedHandoffs[0]?.message).not.toContain('Private instruction.')

    const targetHome = join(targetRoot, 'atlas-target')
    expect(
      await readFile(join(targetHome, 'memory/archive/migrated-home-chat-2.md'), 'utf8')
    ).toContain('Ship v3.0 when ready.')
    expect(await readFile(join(targetHome, 'memory/migration-handoff-2.md'), 'utf8')).toContain(
      '## Recent Conversation Recap'
    )
    const memoryAfterFirst = await readFile(join(targetHome, 'MEMORY.md'), 'utf8')
    expect(memoryAfterFirst).toContain('2026-12-09: Migrated from source-mac')
    expect(memoryAfterFirst).toContain('memory/migration-handoff-2.md')
    expect(memoryAfterFirst).toContain('memory/archive/migrated-home-chat-2.md')

    // Second import of the same bundle into the same bot: idempotent!
    const second = await importBotMigrationBundle(deps, bundle, { name: 'Atlas Target' })
    expect(second.reimported).toBe(true)
    expect(storedBots).toHaveLength(1)
    expect(postedHandoffs).toHaveLength(1)
    expect(second.migrated.handoff?.postedToHomeChat).toBe(false)
    expect(second.migrated.handoff?.skippedReason).toBe('already posted to Home Chat')
    expect(second.migrated.handoff?.memoryPointerAppended).toBe(false)

    expect(await readFile(join(targetHome, BOT_MIGRATION_TRANSCRIPT_PATH), 'utf8')).toBe(
      'Earlier transcript.\n'
    )
    expect(await readFile(join(targetHome, BOT_MIGRATION_HANDOFF_PATH), 'utf8')).toBe(
      'Earlier handoff.\n'
    )
    const memoryAfterSecond = await readFile(join(targetHome, 'MEMORY.md'), 'utf8')
    const pointerMatches = memoryAfterSecond.match(/memory\/migration-handoff-2\.md/g) ?? []
    expect(pointerMatches).toHaveLength(1)
  })

  it('respects --no-handoff by archiving files without posting to Home Chat', async () => {
    const targetRoot = await makeTempDir('orca-no-handoff-')
    const postSpy = vi.fn(async () => {})
    const sourceRoot = await makeTempDir('orca-no-handoff-src-')
    const sourceBot = makeBot()
    const sourceHome = join(sourceRoot, sourceBot.folder)
    await mkdir(sourceHome, { recursive: true })
    await writeBotHome(localBotHomeFilesystem, sourceHome, sourceBot)
    await writeFile(join(sourceHome, 'SOUL.md'), '# Atlas\n')

    const bundle = await exportBotMigrationBundle({
      bot: sourceBot,
      home: sourceHome,
      automations: [],
      homeChatItems: [
        makeJournalItem(1, {
          kind: 'message',
          role: 'user',
          blocks: [{ type: 'text', text: 'Hello' }]
        })
      ]
    })

    const report = await importBotMigrationBundle(
      {
        bots: {
          create: async (params) => {
            const created: Bot = {
              ...makeBot(),
              id: 'bot_no_handoff',
              name: params.name,
              folder: 'nh'
            }
            await mkdir(join(targetRoot, 'nh'), { recursive: true })
            await writeBotHome(localBotHomeFilesystem, join(targetRoot, 'nh'), created)
            return created
          },
          delete: async () => ({ deleted: true }),
          setAvatarImage: async () => makeBot()
        },
        botsRoot: () => targetRoot,
        createAutomation: async () => ({ id: 'auto_1' }),
        postHandoffToHomeChat: postSpy
      },
      bundle,
      { noHandoff: true }
    )

    expect(postSpy).not.toHaveBeenCalled()
    expect(report.migrated.handoff?.postedToHomeChat).toBe(false)
    expect(report.migrated.handoff?.skippedReason).toBe('skipped (--no-handoff)')
    expect(report.migrated.handoff?.transcriptArchived).toBe(true)
    expect(report.migrated.handoff?.summaryWritten).toBe(true)
  })

  it('parses human-readable byte sizes and keeps MEMORY.md pointer append idempotent', () => {
    expect(parseMigrationByteSize('1024')).toBe(1024)
    expect(parseMigrationByteSize('512kb')).toBe(512 * 1024)
    expect(parseMigrationByteSize('2MB')).toBe(2 * 1024 * 1024)
    expect(parseMigrationByteSize('0')).toBeNull()
    expect(parseMigrationByteSize('bogus')).toBeNull()

    const line = '- 2026-12-09: Migrated from mac; handoff summary in memory/migration-handoff.md.'
    const first = appendMigrationMemoryPointer('# Memory\n', line)
    expect(first.appended).toBe(true)
    const second = appendMigrationMemoryPointer(first.content, line)
    expect(second.appended).toBe(false)
    expect(second.content).toBe(first.content)

    const empty = formatHomeChatTranscript({ botName: 'Atlas', items: [] })
    expect(empty.markdown).toBe('')
    expect(empty.messageCount).toBe(0)
  })
})
