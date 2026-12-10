import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BOT_MIGRATION_BUNDLE_KIND,
  BOT_MIGRATION_SCHEMA_VERSION,
  type BotMigrationBundleV1,
  type BotMigrationImportReport
} from '../../shared/bots/bot-migration-bundle'
import { normalizeCommandPositionals, parseArgs, validateCommandAndFlags } from '../arguments/args'
import { specPaths } from '../discovery/command-spec'
import { COMMAND_SPECS } from '../specs'
import {
  createBotMigrationHandlers,
  decodeMigrationBundleBytes,
  encodeMigrationBundleBytes
} from './bot-migration'

const tempDirs: string[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-cli-bot-migration-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function sampleBundle(): BotMigrationBundleV1 {
  return {
    schemaVersion: BOT_MIGRATION_SCHEMA_VERSION,
    kind: BOT_MIGRATION_BUNDLE_KIND,
    exportedAt: '2026-12-09T12:00:00.000Z',
    bot: { name: 'Ranger', agent: 'claude', purpose: 'Watches releases.' },
    files: [{ path: 'SOUL.md', content: '# Ranger\n\nWatches releases.\n', encoding: 'utf8' }],
    tools: [],
    automations: [],
    openItems: [],
    secretsRequired: [],
    exportWarnings: []
  }
}

function sampleReport(dryRun = false): BotMigrationImportReport {
  return {
    dryRun,
    bot: {
      id: dryRun ? null : 'bot_new_1',
      name: 'Ranger',
      agent: 'claude',
      folder: dryRun ? null : 'ranger'
    },
    migrated: { files: 1, skills: [], memoryFiles: 0, tools: [], automations: [], items: [] },
    skipped: [],
    secretsRequired: [],
    warnings: []
  }
}

const COMMAND_PATHS = COMMAND_SPECS.flatMap((spec) => specPaths(spec))

function parseCli(argv: string[]) {
  const parsed = normalizeCommandPositionals(
    COMMAND_SPECS,
    parseArgs(argv, COMMAND_PATHS, COMMAND_SPECS)
  )
  validateCommandAndFlags(COMMAND_SPECS, parsed)
  return parsed
}

describe('bot export/import CLI argument parsing', () => {
  it('parses bot export and bot import without stealing existing bot import subcommands', () => {
    const exp = parseCli([
      'bot',
      'export',
      'ranger',
      '--out',
      'ranger.json.gz',
      '--max-file-size',
      '512kb'
    ])
    expect(exp.commandPath).toEqual(['bot', 'export'])
    expect(exp.flags.get('bot')).toBe('ranger')
    expect(exp.flags.get('out')).toBe('ranger.json.gz')
    expect(exp.flags.get('max-file-size')).toBe('512kb')

    const impFile = parseCli([
      'bot',
      'import',
      'ranger.json.gz',
      '--dry-run',
      '--no-handoff',
      '--name',
      'Ranger 2'
    ])
    expect(impFile.commandPath).toEqual(['bot', 'import'])
    expect(impFile.flags.get('file')).toBe('ranger.json.gz')
    expect(impFile.flags.get('dry-run')).toBe(true)
    expect(impFile.flags.get('no-handoff')).toBe(true)
    expect(impFile.flags.get('name')).toBe('Ranger 2')

    const impRemote = parseCli([
      'bot',
      'import',
      '--from-orca',
      'prod-mac',
      '--bot',
      'ranger',
      '--max-file-size',
      '1mb',
      '--no-handoff'
    ])
    expect(impRemote.commandPath).toEqual(['bot', 'import'])
    expect(impRemote.flags.get('from-orca')).toBe('prod-mac')
    expect(impRemote.flags.get('bot')).toBe('ranger')
    expect(impRemote.flags.get('max-file-size')).toBe('1mb')
    expect(impRemote.flags.get('no-handoff')).toBe(true)

    // Existing subcommands remain intact
    expect(parseCli(['bot', 'import', 'sources']).commandPath).toEqual(['bot', 'import', 'sources'])
    const impRead = parseCli(['bot', 'import', 'read', 'SOUL.md'])
    expect(impRead.commandPath).toEqual(['bot', 'import', 'read'])
    expect(impRead.flags.get('path')).toBe('SOUL.md')
    expect(parseCli(['bot', 'import', 'plan', '--file', 'p.json']).commandPath).toEqual([
      'bot',
      'import',
      'plan'
    ])
    expect(parseCli(['bot', 'import', 'done', '--file', 'd.json']).commandPath).toEqual([
      'bot',
      'import',
      'done'
    ])
  })
})

describe('bot export/import CLI handlers', () => {
  it('exports to .json.gz and imports back from file', async () => {
    const dir = await makeTempDir()
    const outPath = join(dir, 'ranger.orca-bot.json.gz')
    const bundle = sampleBundle()
    const calls: { method: string; params: unknown }[] = []
    const client = {
      userDataPath: dir,
      call: vi.fn(async (method: string, params?: unknown) => {
        calls.push({ method, params })
        if (method === 'bots.export') {
          return { ok: true, result: { bundle } }
        }
        return { ok: true, result: { report: sampleReport() } }
      })
    } as never

    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    const handlers = createBotMigrationHandlers()

    await handlers['bot export']({
      flags: new Map([
        ['bot', 'ranger'],
        ['out', outPath]
      ]),
      cwd: dir,
      client,
      json: false
    })

    const rawBytes = await readFile(outPath)
    expect(rawBytes[0]).toBe(0x1f)
    expect(rawBytes[1]).toBe(0x8b)
    expect(decodeMigrationBundleBytes(rawBytes, outPath)).toEqual(bundle)
    expect(encodeMigrationBundleBytes(bundle, 'plain.json').toString('utf8')).toContain('"Ranger"')

    await handlers['bot import']({
      flags: new Map<string, string | boolean>([
        ['file', outPath],
        ['name', 'Ranger Copy'],
        ['enable-automations', true]
      ]),
      cwd: dir,
      client,
      json: false
    })

    expect(calls).toEqual([
      { method: 'bots.export', params: { bot: 'ranger' } },
      {
        method: 'bots.import',
        params: { bundle, name: 'Ranger Copy', enableAutomations: true }
      }
    ])
  })

  it('imports directly from a paired Orca server with --from-orca', async () => {
    const dir = await makeTempDir()
    const bundle = sampleBundle()
    const sourceCall = vi.fn(async () => ({ ok: true as const, result: { bundle } }))
    const targetCall = vi.fn(async () => ({
      ok: true as const,
      result: { report: sampleReport(true) }
    }))
    const pairedFactory = vi.fn(() => ({ call: sourceCall }))

    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    const handlers = createBotMigrationHandlers(pairedFactory as never)

    await handlers['bot import']({
      flags: new Map<string, string | boolean>([
        ['from-orca', 'mac-studio'],
        ['bot', 'ranger'],
        ['dry-run', true]
      ]),
      cwd: dir,
      client: { userDataPath: dir, call: targetCall } as never,
      json: true
    })

    expect(pairedFactory).toHaveBeenCalledWith(dir, 'mac-studio')
    expect(sourceCall).toHaveBeenCalledWith('bots.export', { bot: 'ranger' })
    expect(targetCall).toHaveBeenCalledWith('bots.import', { bundle, dryRun: true })
  })
})
