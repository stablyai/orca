import { chmod, mkdtemp, mkdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Automation } from '../../shared/automations/automation-definition'
import type { Bot } from '../../shared/bot-types'
import { BOT_TEXT_LEFT_OUT } from '../../shared/bots/bot-text-scan'
import { generatedBotHomeFiles, localBotHomeFilesystem, writeBotHome } from './bot-home'
import { BotItemsStore } from './bot-items-store'
import { exportBotMigrationBundle } from './bot-migration-export'
import { importBotMigrationBundle } from './bot-migration-import'
import { readBotToolServers } from './bot-tools-file'
import { botToolsPath } from './bot-tools-path'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function makeSourceBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: 'bot_source_host_id_123',
    name: 'Release Ranger',
    folder: 'release-ranger',
    folderWorkspaceId: 'fw_source_host_999',
    agent: 'claude',
    avatar: 'mascot:orca-1',
    avatarColor: '#2563eb',
    avatarOutfit: 'cape',
    members: [{ id: 'U123', name: 'Alice', source: 'slack', workspaceId: 'T123' }],
    slack: null,
    slackApps: [{ teamId: 'T123', teamName: 'Acme Slack', botUserId: 'B123' }],
    linear: null,
    linearWorkspaces: [],
    github: { account: 'acme', installationIds: ['999'] },
    discordServers: [],
    google: true,
    paused: false,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides
  } as Bot
}

function makeAutomation(overrides: Partial<Automation>): Automation {
  return {
    id: 'auto_src_1',
    name: 'Daily release check',
    prompt: 'Check open release blockers and summarize.',
    precheck: null,
    agentId: 'claude',
    bot: { botId: 'bot_source_host_id_123', runsIn: 'new', resultsTo: 'chat' },
    projectId: '',
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local_host_service',
    workspaceMode: 'existing',
    workspaceId: null,
    baseBranch: null,
    reuseSession: false,
    timezone: 'America/Los_Angeles',
    timezoneExplicit: true,
    rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    dtstart: 1_700_000_000_000,
    enabled: true,
    nextRunAt: 1_700_000_100_000,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 60,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides
  }
}

describe('Orca-to-Orca bot export & import', () => {
  it('exports soul, memory (incl. journal), custom skills with scripts, MCP tools, automations, and open items without secrets or host IDs, then recreates on target', async () => {
    const sourceRoot = await makeTempDir('orca-bot-src-')
    const targetRoot = await makeTempDir('orca-bot-dst-')
    const outsideDir = await makeTempDir('orca-bot-outside-')

    const sourceBot = makeSourceBot()
    const sourceHome = join(sourceRoot, sourceBot.folder)
    await mkdir(sourceHome, { recursive: true })
    await writeBotHome(localBotHomeFilesystem, sourceHome, sourceBot)

    // Populate SOUL.md, MEMORY.md (with a secret line), memory/ + memory/journal/
    await writeFile(
      join(sourceHome, 'SOUL.md'),
      '# Release Ranger\n\nWatches release readiness and flags regressions.\n'
    )
    await writeFile(
      join(sourceHome, 'MEMORY.md'),
      `${[
        '# Memory',
        '- 2026-12-01: Release cut happens Tuesdays at 10am.',
        '- API_KEY=sk-ant-supersecretvalue123456'
      ].join('\n')}\n`
    )
    await mkdir(join(sourceHome, 'memory', 'journal'), { recursive: true })
    await writeFile(join(sourceHome, 'memory', 'releases.md'), 'Release checklist notes.\n')
    await writeFile(
      join(sourceHome, 'memory', 'journal', '2026-12-01.md'),
      '- Shipped v2.4 cleanly.\n'
    )

    // Populate custom skill with an executable script and a refused .env secret file + outside symlink
    const skillDir = join(sourceHome, 'skills', 'release-audit')
    await mkdir(join(skillDir, 'scripts'), { recursive: true })
    await writeFile(
      join(skillDir, 'SKILL.md'),
      '---\nname: release-audit\ndescription: Audits release artifacts\n---\nRun scripts/check.sh\n'
    )
    const scriptPath = join(skillDir, 'scripts', 'check.sh')
    await writeFile(scriptPath, '#!/usr/bin/env bash\necho "ok"\n')
    if (process.platform !== 'win32') {
      await chmod(scriptPath, 0o755)
    }
    await writeFile(join(skillDir, '.env'), 'SECRET_TOKEN=ghp_neverexportme123456\n')
    await writeFile(join(outsideDir, 'escape.txt'), 'outside content')
    if (process.platform !== 'win32') {
      await symlink(join(outsideDir, 'escape.txt'), join(skillDir, 'escape-link.md'))
    }

    // Write MCP tools config (.orca/bot-tools.json) with inline HTTP headers and command env secrets
    const toolsFile = botToolsPath(sourceHome)
    await mkdir(join(sourceHome, '.orca'), { recursive: true })
    await writeFile(
      toolsFile,
      JSON.stringify({
        servers: [
          {
            name: 'sentry',
            url: 'https://mcp.sentry.io/sse?api_key=tvly-leak1234567890',
            transport: 'http',
            headers: { Authorization: 'Bearer sk-should-never-appear-12345' }
          },
          {
            name: 'custom-cli',
            command: 'npx',
            args: ['-y', '@acme/mcp-server'],
            env: { ACME_API_KEY: 'super-secret-env-value', ACME_REGION: 'us-west' }
          }
        ]
      })
    )

    // Automations: 1 portable schedule (with Slack delivery remapped), 1 local-repo bound, 1 event-triggered, 1 once wait
    const automations: Automation[] = [
      makeAutomation({
        id: 'auto_portable_1',
        name: 'Morning release digest',
        bot: {
          botId: sourceBot.id,
          runsIn: 'new',
          resultsTo: { channel: 'C01234', ref: 'slack:T123:C01234', label: '#releases' }
        }
      }),
      makeAutomation({
        id: 'auto_local_repo',
        name: 'Local repo lint',
        projectId: 'repo_local_999',
        workspaceId: 'wt_local_888'
      }),
      makeAutomation({
        id: 'auto_event_slack',
        name: 'Slack alert responder',
        on: [{ source: 'slack', event: 'message', place: 'slack:T123:C01234' } as never]
      }),
      makeAutomation({
        id: 'auto_once_wait',
        name: 'One-shot wait',
        once: { by: Date.now() + 3_600_000 }
      })
    ]

    // Open items + closed item in an in-memory BotItemsStore
    const sourceItemsStore = BotItemsStore.open(':memory:')
    const sourceActor = { kind: 'bot' as const, botId: sourceBot.id, chatId: 'chat_src_home' }
    const item1 = sourceItemsStore.add(
      {
        ownerBotId: sourceBot.id,
        chatId: 'chat_src_home',
        source: { kind: 'home', title: null },
        title: 'Prepare v2.5 release notes',
        description: 'Collect merged PRs for v2.5.',
        doneMeans: 'Release notes reviewed by owner.',
        status: 'working',
        links: [
          { kind: 'automation', ref: 'auto_portable_1' },
          { kind: 'automation', ref: 'auto_local_repo' },
          { kind: 'dispatch', ref: 'ctx_src_dispatch_42' },
          { kind: 'pr', ref: 'acme/app#42' },
          { kind: 'file', ref: 'memory/releases.md' },
          { kind: 'file', ref: '/Users/alice/private/secret.txt' }
        ]
      },
      sourceActor
    )
    sourceItemsStore.comment(
      item1.uid,
      'Drafted initial changelog.',
      sourceActor,
      [],
      1_700_000_010_000
    )
    sourceItemsStore.comment(
      item1.uid,
      'Note: token=ghp_secretcomment12345678 should be redacted.',
      sourceActor,
      [],
      1_700_000_020_000
    )

    const closedItem = sourceItemsStore.add(
      {
        ownerBotId: sourceBot.id,
        chatId: 'chat_src_home',
        source: { kind: 'home', title: null },
        title: 'Old closed task',
        status: 'planned',
        links: []
      },
      sourceActor
    )
    sourceItemsStore.close(closedItem.uid, 'done', 'Finished earlier', sourceActor)

    // 1. Export
    const bundle = await exportBotMigrationBundle({
      bot: sourceBot,
      home: sourceHome,
      automations,
      itemsStore: sourceItemsStore
    })

    const serialized = JSON.stringify(bundle)
    // Never contain plaintext secrets or host-bound IDs!
    expect(serialized).not.toContain('sk-ant-supersecretvalue123456')
    expect(serialized).not.toContain('ghp_neverexportme123456')
    expect(serialized).not.toContain('sk-should-never-appear-12345')
    expect(serialized).not.toContain('tvly-leak1234567890')
    expect(serialized).not.toContain('super-secret-env-value')
    expect(serialized).not.toContain('ghp_secretcomment12345678')
    expect(serialized).not.toContain('bot_source_host_id_123')
    expect(serialized).not.toContain('fw_source_host_999')
    expect(serialized).not.toContain('T123')
    expect(serialized).not.toContain('C01234')
    expect(serialized).not.toContain('repo_local_999')
    expect(serialized).not.toContain('wt_local_888')

    // Orca-written files excluded from bundle
    const filePaths = bundle.files.map((f) => f.path)
    expect(filePaths).not.toContain('CLAUDE.md')
    expect(filePaths).not.toContain('AGENTS.md')
    expect(filePaths).not.toContain('bot.json')
    expect(filePaths).toContain('SOUL.md')
    expect(filePaths).toContain('MEMORY.md')
    expect(filePaths).toContain('memory/releases.md')
    expect(filePaths).toContain('memory/journal/2026-12-01.md')
    expect(filePaths).toContain('skills/release-audit/SKILL.md')
    expect(filePaths).toContain('skills/release-audit/scripts/check.sh')
    expect(filePaths).not.toContain('skills/release-audit/.env')
    expect(filePaths).not.toContain('skills/release-audit/escape-link.md')

    // Secret line in MEMORY.md was redacted
    const exportedMemory = bundle.files.find((f) => f.path === 'MEMORY.md')!
    expect(exportedMemory.content).toContain(BOT_TEXT_LEFT_OUT)

    // MCP tools exported without secret values, listing required header/env names
    expect(bundle.tools).toEqual([
      {
        kind: 'http',
        name: 'sentry',
        url: 'https://mcp.sentry.io/sse',
        transport: 'http',
        requiredHeaders: ['Authorization']
      },
      {
        kind: 'command',
        name: 'custom-cli',
        command: 'npx',
        args: ['-y', '@acme/mcp-server'],
        requiredEnv: ['ACME_API_KEY', 'ACME_REGION']
      }
    ])
    expect(bundle.secretsRequired).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ scope: 'mcp-tool', target: 'sentry', names: ['Authorization'] }),
        expect.objectContaining({
          scope: 'mcp-tool',
          target: 'custom-cli',
          names: ['ACME_API_KEY', 'ACME_REGION']
        }),
        expect.objectContaining({ scope: 'connector', target: 'slack' }),
        expect.objectContaining({ scope: 'connector', target: 'github' }),
        expect.objectContaining({ scope: 'connector', target: 'google' })
      ])
    )

    // Only open items exported (closed item excluded)
    expect(bundle.openItems).toHaveLength(1)
    expect(bundle.openItems[0]?.title).toBe('Prepare v2.5 release notes')
    expect(bundle.openItems[0]?.comments).toHaveLength(2)

    // 2. Dry-run import creates nothing on target
    const createdAutomations: { id: string; input: unknown }[] = []
    let createdBots = 0
    const targetItemsStore = BotItemsStore.open(':memory:')
    const targetDeps = {
      bots: {
        create: async (params: { name: string; agent?: Bot['agent']; avatar?: string }) => {
          createdBots += 1
          const newBot: Bot = {
            ...makeSourceBot(),
            id: `bot_target_fresh_${createdBots}`,
            name: params.name,
            folder: 'release-ranger',
            folderWorkspaceId: `fw_target_${createdBots}`,
            agent: params.agent ?? 'claude',
            slackApps: [],
            github: null,
            google: false,
            members: []
          }
          const folder = join(targetRoot, newBot.folder)
          await mkdir(folder, { recursive: true })
          await writeBotHome(localBotHomeFilesystem, folder, newBot)
          return newBot
        },
        delete: async () => ({ deleted: true }),
        setAvatarImage: async () => makeSourceBot()
      },
      botsRoot: () => targetRoot,
      createAutomation: async (input: unknown) => {
        const id = `auto_target_${createdAutomations.length + 1}`
        createdAutomations.push({ id, input })
        return { id }
      },
      itemsStore: targetItemsStore
    }

    const dryReport = await importBotMigrationBundle(targetDeps, bundle, { dryRun: true })
    expect(dryReport.dryRun).toBe(true)
    expect(createdBots).toBe(0)
    expect(createdAutomations).toHaveLength(0)
    expect(dryReport.migrated.automations).toHaveLength(1)
    expect(
      dryReport.skipped.some((s) => s.kind === 'automation' && s.name === 'Local repo lint')
    ).toBe(true)

    // 3. Real import into temp target root
    const report = await importBotMigrationBundle(targetDeps, bundle, {
      name: 'Release Ranger Target'
    })
    expect(report.dryRun).toBe(false)
    expect(report.bot.id).toBe('bot_target_fresh_1')
    expect(report.bot.name).toBe('Release Ranger Target')
    expect(report.migrated.skills).toEqual(['release-audit'])
    expect(report.migrated.tools).toEqual(['sentry', 'custom-cli'])
    expect(report.migrated.automations).toEqual([
      {
        bundleId: 'a1',
        id: 'auto_target_1',
        name: 'Morning release digest',
        enabled: false,
        resultsRemappedToChat: true
      }
    ])
    expect(report.migrated.items).toEqual([
      {
        bundleId: 'i1',
        sourceNumber: 1,
        targetNumber: 1,
        title: 'Prepare v2.5 release notes',
        comments: 2,
        remappedAutomationLinks: 1
      }
    ])

    // Verify target home files: Orca-written files were regenerated with NEW bot ID & name
    const targetHome = join(targetRoot, 'release-ranger')
    const targetBotJson = JSON.parse(await readFile(join(targetHome, 'bot.json'), 'utf8'))
    expect(targetBotJson.id).toBe('bot_target_fresh_1')
    expect(targetBotJson.name).toBe('Release Ranger Target')
    const targetAgentsMd = await readFile(join(targetHome, 'AGENTS.md'), 'utf8')
    expect(targetAgentsMd).toBe(
      generatedBotHomeFiles({
        ...makeSourceBot(),
        id: 'bot_target_fresh_1',
        name: 'Release Ranger Target',
        members: [],
        slackApps: [],
        github: null,
        google: false
      }).find((f) => f.path === 'AGENTS.md')!.text
    )

    // Verify journal & custom skill script (with executable bit preserved on POSIX)
    expect(
      await readFile(join(targetHome, 'memory', 'journal', '2026-12-01.md'), 'utf8')
    ).toContain('Shipped v2.4 cleanly.')
    const targetScript = join(targetHome, 'skills', 'release-audit', 'scripts', 'check.sh')
    expect(await readFile(targetScript, 'utf8')).toContain('echo "ok"')
    if (process.platform !== 'win32') {
      const mode = (await stat(targetScript)).mode
      expect(mode & 0o111).not.toBe(0)
    }

    // Verify MCP tools restored without any secrets
    const targetTools = await readBotToolServers(targetHome)
    expect(targetTools).toEqual([
      { name: 'sentry', url: 'https://mcp.sentry.io/sse', transport: 'http' },
      { name: 'custom-cli', command: 'npx', args: ['-y', '@acme/mcp-server'] }
    ])

    // Verify open item links were remapped to target automation ID and host-bound dispatch link dropped
    const targetItem = targetItemsStore.list({
      botId: 'bot_target_fresh_1',
      statuses: ['working'],
      limit: 10
    }).items[0]!
    expect(targetItem.title).toBe('Prepare v2.5 release notes')
    const targetLinks = targetItemsStore.links(targetItem.uid)
    expect(targetLinks.map((l) => `${l.kind}:${l.ref}`).sort()).toEqual([
      'automation:auto_target_1',
      'file:memory/releases.md',
      'pr:acme/app#42'
    ])
    const targetComments = targetItemsStore
      .events(targetItem.uid, 0, 50)
      .filter((e) => e.kind === 'commented')
    expect(targetComments).toHaveLength(2)
    expect(targetComments[0]?.data.text).toBe('Drafted initial changelog.')
    expect(targetComments[1]?.data.text).toContain(BOT_TEXT_LEFT_OUT)
  })

  it('preserves waiting and needs_you open item statuses and deletes partially created bot on failure', async () => {
    const sourceRoot = await makeTempDir('orca-bot-src-status-')
    const targetRoot = await makeTempDir('orca-bot-dst-status-')
    const sourceBot = makeSourceBot({ id: 'bot_status_src', folder: 'status-bot' })
    const sourceHome = join(sourceRoot, sourceBot.folder)
    await mkdir(sourceHome, { recursive: true })
    await writeBotHome(localBotHomeFilesystem, sourceHome, sourceBot)

    const sourceItemsStore = BotItemsStore.open(':memory:')
    const sourceActor = { kind: 'bot' as const, botId: sourceBot.id, chatId: 'chat_src' }
    const waitingItem = sourceItemsStore.add(
      {
        ownerBotId: sourceBot.id,
        chatId: 'chat_src',
        source: { kind: 'home', title: null },
        title: 'Waiting on CI',
        status: 'planned',
        links: []
      },
      sourceActor
    )
    sourceItemsStore.set(waitingItem.uid, { status: 'waiting', note: 'CI build #42' }, sourceActor)

    const needsYouItem = sourceItemsStore.add(
      {
        ownerBotId: sourceBot.id,
        chatId: 'chat_src',
        source: { kind: 'home', title: null },
        title: 'Approve deploy',
        status: 'planned',
        links: []
      },
      sourceActor
    )
    sourceItemsStore.set(
      needsYouItem.uid,
      { status: 'needs_you', comment: 'Ready for prod?' },
      sourceActor
    )

    const bundle = await exportBotMigrationBundle({
      bot: sourceBot,
      home: sourceHome,
      automations: [],
      itemsStore: sourceItemsStore
    })

    const targetItemsStore = BotItemsStore.open(':memory:')
    const deleted: string[] = []
    const makeBotDeps = (failAutomation: boolean) => ({
      bots: {
        create: async (params: { name: string; agent?: Bot['agent'] }) => {
          const newBot: Bot = {
            ...sourceBot,
            id: 'bot_target_status_1',
            name: params.name,
            folder: 'status-bot',
            agent: params.agent ?? 'claude',
            slackApps: [],
            github: null,
            google: false,
            members: []
          }
          const folder = join(targetRoot, newBot.folder)
          await mkdir(folder, { recursive: true })
          await writeBotHome(localBotHomeFilesystem, folder, newBot)
          return newBot
        },
        delete: async ({ botId }: { botId: string }) => {
          deleted.push(botId)
          return { deleted: true }
        },
        setAvatarImage: async () => sourceBot
      },
      botsRoot: () => targetRoot,
      createAutomation: async () => {
        if (failAutomation) {
          throw new Error('simulated automation create failure')
        }
        return { id: 'auto_1' }
      },
      itemsStore: targetItemsStore
    })

    await importBotMigrationBundle(makeBotDeps(false), bundle)
    const importedItems = targetItemsStore.list({
      botId: 'bot_target_status_1',
      statuses: ['planned', 'working', 'waiting', 'needs_you'],
      order: 'asc',
      limit: 10
    }).items
    expect(importedItems.map((i) => ({ title: i.title, status: i.status }))).toEqual([
      { title: 'Waiting on CI', status: 'waiting' },
      { title: 'Approve deploy', status: 'needs_you' }
    ])

    // Rollback on failure deletes the newly created bot
    const bundleWithAutomation = {
      ...bundle,
      automations: [
        {
          bundleId: 'a1',
          name: 'Failing schedule',
          prompt: 'Run check',
          rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
          timezone: 'UTC',
          enabled: false,
          runsIn: 'new' as const,
          resultsTo: 'chat' as const,
          portable: true,
          nonPortableReasons: []
        }
      ]
    }
    await expect(importBotMigrationBundle(makeBotDeps(true), bundleWithAutomation)).rejects.toThrow(
      'simulated automation create failure'
    )
    expect(deleted).toEqual(['bot_target_status_1'])
  })

  it('exports owner DM resultsTo and remaps it to bot chat on dry-run and import', async () => {
    const sourceRoot = await makeTempDir('orca-bot-src-owner-')
    const targetRoot = await makeTempDir('orca-bot-dst-owner-')
    const sourceBot = makeSourceBot({ id: 'bot_owner_src', folder: 'owner-bot' })
    const sourceHome = join(sourceRoot, sourceBot.folder)
    await mkdir(sourceHome, { recursive: true })
    await writeBotHome(localBotHomeFilesystem, sourceHome, sourceBot)

    const bundle = await exportBotMigrationBundle({
      bot: sourceBot,
      home: sourceHome,
      automations: [
        makeAutomation({
          id: 'auto_owner_dm',
          name: 'Owner DM digest',
          bot: { botId: sourceBot.id, runsIn: 'new', resultsTo: 'owner' as never }
        })
      ]
    })
    expect(bundle.automations).toHaveLength(1)
    expect(bundle.automations[0]?.resultsTo).toBe('owner')

    const createdAutomations: { id: string; input: unknown }[] = []
    const deps = {
      bots: {
        create: async (params: { name: string; agent?: Bot['agent'] }) => {
          const newBot: Bot = {
            ...sourceBot,
            id: 'bot_target_owner_1',
            name: params.name,
            folder: 'owner-bot',
            agent: params.agent ?? 'claude',
            slackApps: [],
            github: null,
            google: false,
            members: []
          }
          const folder = join(targetRoot, newBot.folder)
          await mkdir(folder, { recursive: true })
          await writeBotHome(localBotHomeFilesystem, folder, newBot)
          return newBot
        },
        delete: async () => ({ deleted: true }),
        setAvatarImage: async () => sourceBot
      },
      botsRoot: () => targetRoot,
      createAutomation: async (input: unknown) => {
        const id = `auto_target_${createdAutomations.length + 1}`
        createdAutomations.push({ id, input })
        return { id }
      }
    }

    const dryReport = await importBotMigrationBundle(deps, bundle, { dryRun: true })
    expect(dryReport.migrated.automations).toEqual([
      {
        bundleId: 'a1',
        id: null,
        name: 'Owner DM digest',
        enabled: false,
        resultsRemappedToChat: true
      }
    ])
    expect(dryReport.skipped).toContainEqual(
      expect.objectContaining({
        kind: 'automation',
        name: 'Owner DM digest',
        reason: expect.stringContaining('owner DM')
      })
    )

    const report = await importBotMigrationBundle(deps, bundle)
    expect(report.migrated.automations).toEqual([
      {
        bundleId: 'a1',
        id: 'auto_target_1',
        name: 'Owner DM digest',
        enabled: false,
        resultsRemappedToChat: true
      }
    ])
    expect(createdAutomations).toHaveLength(1)
    expect(createdAutomations[0]?.input).toMatchObject({
      name: 'Owner DM digest',
      bot: { botId: 'bot_target_owner_1', runsIn: 'new', resultsTo: 'chat' }
    })
  })
})
