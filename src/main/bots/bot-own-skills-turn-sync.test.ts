import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  getAppEnvironment,
  setAppEnvironment,
  type AppEnvironment
} from '../../shared/app-lifecycle/app-environment'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { Bot, BotAgent } from '../../shared/bot-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { AgentSessionHandoverContext } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { structuredAgentSessionRideAlong } from '../native-chat/agent-session-wire/structured-agent-session-ride-along'
import { initDataPath } from '../persistence/loading-store/user-data-path'
import { botHomeFolder, localBotHomeFilesystem } from './bot-home'
import { createBotMemoryRecord } from './bot-memory-record'
import { botStructuredSessionWiring } from './bot-structured-session-wiring'
import { makeTestBot } from './bot.test-fixture'

const writeSkill = async (home: string, name: string, body: string) => {
  await mkdir(join(home, 'skills', name), { recursive: true })
  await writeFile(
    join(home, 'skills', name, 'SKILL.md'),
    `---\nname: ${name}\ndescription: Skill ${name}\n---\n${body}\n`,
    'utf8'
  )
}
const emptyReadItems = async () => ({ items: [], openerIds: new Map<string, string>(), head: 0 })
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ride-along only reads appendItem and reads.automationResultNotes.
const stubJournal = {
  appendItem: async () => ({ itemId: 'i', sequence: 1 }),
  reads: { automationResultNotes: async () => ({ items: [], submissions: [] }) }
} as unknown as AgentSessionHandoverContext['journal']
const makeSub = (clientMessageId: string, fence: number) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ride-along reads only clientMessageId, fence, and source.
  ({ clientMessageId, fence, source: { kind: 'composer' } }) as unknown as Parameters<
    typeof structuredAgentSessionRideAlong
  >[1]

describe('mid-chat own-skill copy sync on Windows Antigravity', () => {
  let root: string
  let previousEnv: AppEnvironment
  beforeEach(async () => {
    previousEnv = getAppEnvironment()
    root = await mkdtemp(join(tmpdir(), 'orca-bot-own-skills-turn-sync-'))
    const userData = join(root, 'userData')
    await mkdir(userData, { recursive: true })
    setAppEnvironment({ ...previousEnv, getPath: () => userData, getAppPath: () => userData })
    initDataPath()
  })
  afterEach(async () => {
    setAppEnvironment(previousEnv)
    initDataPath()
    await rm(root, { recursive: true, force: true })
  })

  async function setupSession(
    id: string,
    opts: {
      agent?: BotAgent
      provider?: string
      platform?: NodeJS.Platform
      lookAround?: boolean
      initialSkills?: Record<string, string>
    } = {}
  ) {
    const agent = opts.agent ?? 'antigravity'
    const platform = opts.platform ?? 'win32'
    const bot = makeTestBot({ id, folder: id, agent })
    const home = botHomeFolder(bot)
    await mkdir(home, { recursive: true })
    await writeFile(join(home, 'SOUL.md'), '# Bot\n')
    await Promise.all(
      Object.entries(opts.initialSkills ?? {}).map(([n, b]) => writeSkill(home, n, b))
    )
    let bots: Bot[] = [bot]
    let external = false
    const noop = () => {}
    const wiring = botStructuredSessionWiring({
      a2a: { isSession: (sid) => external && sid === id, instructions: async () => 'Public' },
      store: () => ({ getBots: () => bots, getRepos: () => [], getSettings: () => ({}) }),
      bots: {
        endFirstRun: async () => {},
        memory: createBotMemoryRecord(localBotHomeFilesystem),
        setHome: async () => bot
      },
      chats: {
        sourcesAfter: async () => ({ places: [], urls: [] }),
        latestTurn: async () => [],
        turnRanSince: async () => false
      },
      work: { turnNote: async () => null, handedOver: noop, turnEnded: noop },
      lookAround: {
        botOfLook: (sid) => (opts.lookAround && sid === id ? bot.id : null),
        botOfTidyUp: () => null,
        lookTurnIsQuiet: () => false
      },
      turnReplied: noop,
      platform
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: launch/instructions wiring reads only these fields.
    const record = {
      sessionId: id,
      provider: opts.provider ?? agent,
      location: {
        kind: 'local',
        workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
        wslDistro: null
      },
      providerHandleChain: [],
      instructionsKey: null
    } as unknown as AgentSessionRecord
    await wiring.prepareSessionLaunch(record, home)
    await wiring.resolveSessionInstructions(record, home, null, false)
    const handOverTurn = async (
      msgId: string,
      text: string,
      fence = 1,
      o?: { accept?: boolean; reclaims?: number; signal?: AbortSignal; steerTurnId?: string }
    ) => {
      const rideAlong = structuredAgentSessionRideAlong(
        { sessionId: id, journal: stubJournal, turnContext: wiring.turnContext },
        makeSub(msgId, fence),
        { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
      )
      const scope = o?.steerTurnId
        ? ({ kind: 'turn', turnItemId: o.steerTurnId } as const)
        : AGENT_JOURNAL_THREAD_SCOPE
      for (let i = 0; i < (o?.reclaims ?? 1); i += 1) {
        await rideAlong.claim(fence, scope, o?.signal)
      }
      if (o?.accept !== false) {
        await rideAlong.taken(fence)
      }
    }
    return {
      home,
      handOverTurn,
      reply: (turnId: string) => wiring.turnContext.turnReplied?.(id, turnId, emptyReadItems),
      before: (signal?: AbortSignal) => wiring.turnContext.beforeHandover?.(id, signal),
      compact: () => wiring.turnContext.compacted?.(id),
      generation: () => wiring.turnContext.compactionGeneration?.(id),
      setExternal: (value: boolean) => (external = value),
      readCopy: (name: string) => readFile(join(home, '.agents/skills', name, 'SKILL.md'), 'utf8'),
      statPath: (rel: string) => lstat(join(home, rel)).catch(() => null),
      deleteBot: () => (bots = [])
    }
  }

  it('forwards ordinary turn state and skill sync while isolating an external session', async () => {
    const s = await setupSession('bot-a2a-boundary')
    await s.handOverTurn('m1', 'edit skills')
    await writeSkill(s.home, 'new-skill', '# owner skill')
    s.compact()
    expect(s.generation()).toBe(1)

    s.setExternal(true)
    s.compact()
    expect(s.generation()).toBe(0)
    expect(s.before()).toBeNull()
    expect(await s.statPath('.agents/skills/new-skill')).toBeNull()

    s.setExternal(false)
    expect(s.generation()).toBe(1)
    const sync = s.before()
    expect(sync).toBeInstanceOf(Promise)
    await sync
    expect(await s.readCopy('new-skill')).toContain('# owner skill')
  })

  it('syncs created, edited, and deleted skills on turnReplied before a follow-up slash command hands over', async () => {
    const s = await setupSession('bot-agy', {
      initialSkills: { existing: '# v1', doomed: '# bye' }
    })
    expect((await s.statPath('.agents/skills'))?.isSymbolicLink()).toBe(false)
    expect(await s.readCopy('existing')).toContain('# v1')
    await s.handOverTurn('m1', 'create skills', 1)
    await writeSkill(s.home, 'created', '# new skill')
    await writeSkill(s.home, 'existing', '# v2')
    await rm(join(s.home, 'skills/doomed'), { recursive: true, force: true })
    s.reply('t1')
    await s.handOverTurn('m2', '/created', 2)
    expect([
      (await s.statPath('.agents/skills'))?.isSymbolicLink(),
      (await s.statPath('.agents/skills/created'))?.isSymbolicLink(),
      await s.statPath('.agents/skills/doomed')
    ]).toEqual([false, false, null])
    expect(await s.readCopy('created')).toContain('# new skill')
    expect(await s.readCopy('existing')).toContain('# v2')
  })

  it('syncs queued turns without leaking dirty state on suppressed or early replies and respects aborts', async () => {
    const s = await setupSession('bot-queued')
    await s.handOverTurn('m1', 'make skill', 1, { reclaims: 2 })
    await writeSkill(s.home, 'steer-skill', '# before steer')
    await s.handOverTurn('m1s', 'steer', 1, { steerTurnId: 'turn-1' })
    expect(await s.readCopy('steer-skill')).toContain('# before steer')
    await writeSkill(s.home, 'queued-skill', '# from turn 1')
    await s.handOverTurn('m2', 'use queued-skill', 2)
    expect(await s.readCopy('queued-skill')).toContain('# from turn 1')
    await writeSkill(s.home, 'turn2-skill', '# from turn 2')
    s.reply('t2')
    await s.before()
    expect(await s.readCopy('turn2-skill')).toContain('# from turn 2')
    expect(s.before()).toBeNull()
    await s.handOverTurn('m3', 'instant', 3, { accept: false })
    s.reply('t3')
    await s.before()
    expect(s.before()).toBeNull()
    const aborted = new AbortController()
    aborted.abort()
    await s.handOverTurn('m4', 'aborted', 4, { accept: false, signal: aborted.signal })
    expect(s.before()).toBeNull()
  })

  it('refreshes copies from non-Antigravity side chats, skips deleted homes, and gates read-only/other hosts', async () => {
    const side = await setupSession('bot-side', { provider: 'claude' })
    await writeSkill(side.home, 'from-claude', '# shared')
    side.reply('t1')
    await side.before()
    expect((await side.statPath('.agents/skills'))?.isSymbolicLink()).toBe(false)
    expect(await side.readCopy('from-claude')).toContain('# shared')

    await rm(join(side.home, 'skills'), { recursive: true, force: true })
    side.reply('t2')
    await side.before()
    expect(await side.statPath('.agents/skills/from-claude')).toBeNull()
    expect(await side.statPath('skills')).toBeNull()
    side.deleteBot()
    await rm(side.home, { recursive: true, force: true })
    side.reply('t3')
    expect(side.before()).toBeNull()
    expect(await lstat(side.home).catch(() => null)).toBeNull()

    const look = await setupSession('bot-skip', { lookAround: true })
    await writeSkill(look.home, 'untouched', '# no sync')
    await look.handOverTurn('l1', 'look')
    look.reply('tl')
    expect(look.before()).toBeNull()
    expect(await look.statPath('.agents/skills/untouched')).toBeNull()
    for (const [id, opts] of [
      ['bot-mac', { platform: 'darwin' as const }],
      ['bot-cl', { agent: 'claude' as const }]
    ] as const) {
      const ctx = await setupSession(id, opts)
      await writeSkill(ctx.home, 'live', '# via link')
      await ctx.handOverTurn('m1', 'hi')
      ctx.reply('t1')
      expect(ctx.before()).toBeNull()
      expect((await ctx.statPath('.agents/skills'))?.isSymbolicLink()).toBe(true)
      expect(await ctx.statPath('.orca/bot-skill-copies.json')).toBeNull()
    }
  })
})
