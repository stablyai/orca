import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  getAppEnvironment,
  setAppEnvironment,
  type AppEnvironment
} from '../../shared/app-lifecycle/app-environment'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem,
  type AgentJournalSubmission
} from '../../shared/agent-session/journal/agent-session-journal-types'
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

const skillDoc = (name: string, body: string) =>
  `---\nname: ${name}\ndescription: Skill ${name}\n---\n${body}\n`
const writeSkill = async (home: string, name: string, body: string) => {
  const dir = join(home, 'skills', name)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'SKILL.md'), skillDoc(name, body), 'utf8')
}
const emptyReadItems = async () => ({ items: [], openerIds: new Map<string, string>(), head: 0 })
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the ride-along reads only appendItem and reads.automationResultNotes.
const stubJournal = {
  appendItem: async () => ({ itemId: 'i', sequence: 1 }),
  reads: { automationResultNotes: async () => ({ items: [], submissions: [] }) }
} as unknown as AgentSessionHandoverContext['journal']
const makeMessage = (text: string): AgentJournalMessageItem => ({
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text }]
})
const makeSubmission = (id: string): AgentJournalSubmission => ({
  clientMessageId: id,
  fence: 1,
  payloadFingerprint: `fp-${id}`,
  dispatchState: 'pending',
  providerItemId: null,
  reason: null,
  source: { kind: 'composer' },
  submittedAt: 1,
  resolvedAt: null
})
const makeLaunchRecord = (bot: Bot, sessionId: string, provider: string): AgentSessionRecord =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: launch/instructions wiring reads only these record fields.
  ({
    sessionId,
    provider,
    location: {
      kind: 'local',
      workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
      wslDistro: null
    },
    providerHandleChain: [],
    instructionsKey: null,
    createdAt: 1,
    updatedAt: 1
  }) as unknown as AgentSessionRecord

describe('mid-chat own-skill copy sync on Windows Antigravity', () => {
  let root: string
  let previousEnv: AppEnvironment

  beforeEach(async () => {
    previousEnv = getAppEnvironment()
    root = await mkdtemp(join(tmpdir(), 'orca-bot-own-skills-turn-sync-'))
    const userData = join(root, 'userData')
    await mkdir(userData, { recursive: true })
    setAppEnvironment({
      ...previousEnv,
      getPath: () => userData,
      getAppPath: () => userData
    })
    initDataPath()
  })

  afterEach(async () => {
    setAppEnvironment(previousEnv)
    initDataPath()
    await rm(root, { recursive: true, force: true })
  })

  async function setupSession(opts: {
    id: string
    agent: BotAgent
    provider?: string
    sessionId: string
    platform: NodeJS.Platform
    lookAround?: boolean
    initialSkills?: Record<string, string>
  }) {
    const bot = makeTestBot({ id: opts.id, folder: opts.id, agent: opts.agent })
    const home = botHomeFolder(bot)
    await mkdir(home, { recursive: true })
    await writeFile(join(home, 'SOUL.md'), '# Bot\n')
    for (const [name, body] of Object.entries(opts.initialSkills ?? {})) {
      await writeSkill(home, name, body)
    }
    let bots: Bot[] = [bot]
    const wiring = botStructuredSessionWiring({
      store: () => ({ getBots: () => bots, getRepos: () => [], getSettings: () => ({}) }),
      bots: {
        endFirstRun: async () => {},
        memory: createBotMemoryRecord(localBotHomeFilesystem),
        setHome: async () => bot
      },
      chats: {
        sourcesAfter: async () => ({ places: [], urls: [] }),
        turnRanSince: async () => false
      },
      work: { turnNote: async () => null, handedOver: () => {}, turnEnded: () => {} },
      lookAround: {
        botOfLook: (id) => (opts.lookAround && id === opts.sessionId ? bot.id : null),
        botOfTidyUp: () => null,
        lookTurnIsQuiet: () => false
      },
      turnReplied: () => {},
      platform: opts.platform
    })
    const record = makeLaunchRecord(bot, opts.sessionId, opts.provider ?? opts.agent)
    await wiring.prepareSessionLaunch(record, home)
    await wiring.resolveSessionInstructions(record, home, null, false)
    const handOverTurn = async (
      msgId: string,
      text: string,
      fence = 1,
      turnOpts?: { accept?: boolean; reclaims?: number; signal?: AbortSignal }
    ) => {
      const rideAlong = structuredAgentSessionRideAlong(
        { sessionId: opts.sessionId, journal: stubJournal, turnContext: wiring.turnContext },
        makeSubmission(msgId),
        makeMessage(text)
      )
      for (let i = 0; i < (turnOpts?.reclaims ?? 1); i += 1) {
        await rideAlong.claim(fence, AGENT_JOURNAL_THREAD_SCOPE, turnOpts?.signal)
      }
      if (turnOpts?.accept !== false) {
        await rideAlong.taken(fence)
      }
    }
    const readCopy = (name: string) =>
      readFile(join(home, '.agents/skills', name, 'SKILL.md'), 'utf8')
    const statPath = (rel: string) => lstat(join(home, rel)).catch(() => null)
    return { home, wiring, handOverTurn, readCopy, statPath, deleteBot: () => (bots = []) }
  }

  it('syncs created, edited, and deleted skills on turnReplied before a follow-up slash command hands over', async () => {
    const { home, wiring, handOverTurn, readCopy, statPath } = await setupSession({
      id: 'bot-agy',
      agent: 'antigravity',
      sessionId: 'session-1',
      platform: 'win32',
      initialSkills: { existing: '# v1', doomed: '# bye' }
    })
    expect((await statPath('.agents/skills'))?.isSymbolicLink()).toBe(false)
    expect(await readCopy('existing')).toContain('# v1')

    await handOverTurn('msg-1', 'create skills', 1)
    await writeSkill(home, 'created', '# new skill')
    await writeSkill(home, 'existing', '# v2')
    await rm(join(home, 'skills/doomed'), { recursive: true, force: true })
    wiring.turnContext.turnReplied?.('session-1', 'turn-1', emptyReadItems)

    // Slash command `/created` skips plan()/launchUpdate() but still awaits beforeHandover.
    await handOverTurn('msg-2', '/created', 2)
    expect((await statPath('.agents/skills'))?.isSymbolicLink()).toBe(false)
    expect((await statPath('.agents/skills/created'))?.isSymbolicLink()).toBe(false)
    expect(await readCopy('created')).toContain('# new skill')
    expect(await readCopy('existing')).toContain('# v2')
    expect(await statPath('.agents/skills/doomed')).toBeNull()
  })

  it('syncs queued turns, stays idempotent on prepareFresh re-claims, and never latches after aborted sends', async () => {
    const { home, wiring, handOverTurn, readCopy } = await setupSession({
      id: 'bot-queued',
      agent: 'antigravity',
      sessionId: 'session-q',
      platform: 'win32'
    })
    // Repeated claims for the same submission (prepareFresh / Codex rebind) run before taken().
    await handOverTurn('msg-1', 'make skill', 1, { reclaims: 2 })
    await writeSkill(home, 'queued-skill', '# from turn 1')
    // Queued Turn 2 claims before Turn 1's turnReplied fires.
    await handOverTurn('msg-2', 'use queued-skill', 2)
    expect(await readCopy('queued-skill')).toContain('# from turn 1')

    // Turn 2 finishes normally.
    await writeSkill(home, 'turn2-skill', '# from turn 2')
    wiring.turnContext.turnReplied?.('session-q', 'turn-2', emptyReadItems)
    await wiring.turnContext.beforeHandover?.('session-q')
    expect(await readCopy('turn2-skill')).toContain('# from turn 2')

    // Aborted send (claim without taken) and pre-aborted signal must not latch unsynced state.
    await handOverTurn('msg-3', 'aborted', 3, { accept: false })
    const aborted = new AbortController()
    aborted.abort()
    expect(wiring.turnContext.beforeHandover?.('session-q', aborted.signal)).toBeNull()

    await handOverTurn('msg-4', 'make after-abort', 4)
    await writeSkill(home, 'after-abort', '# recovered')
    wiring.turnContext.turnReplied?.('session-q', 'turn-4', emptyReadItems)
    await wiring.turnContext.beforeHandover?.('session-q')
    expect(await readCopy('after-abort')).toContain('# recovered')
    // Settled turn leaves no off-by-one latch on the next handover.
    expect(wiring.turnContext.beforeHandover?.('session-q')).toBeNull()
  })

  it('refreshes copies from non-Antigravity side chats, skips deleted homes, and gates read-only/other hosts', async () => {
    const side = await setupSession({
      id: 'bot-agy-side',
      agent: 'antigravity',
      provider: 'claude',
      sessionId: 'side-claude',
      platform: 'win32'
    })
    await writeSkill(side.home, 'from-claude', '# shared')
    side.wiring.turnContext.turnReplied?.('side-claude', 'turn-1', emptyReadItems)
    await side.wiring.turnContext.beforeHandover?.('side-claude')
    expect((await side.statPath('.agents/skills'))?.isSymbolicLink()).toBe(false)
    expect(await side.readCopy('from-claude')).toContain('# shared')

    await rm(join(side.home, 'skills'), { recursive: true, force: true })
    side.wiring.turnContext.turnReplied?.('side-claude', 'turn-2', emptyReadItems)
    await side.wiring.turnContext.beforeHandover?.('side-claude')
    expect(await side.statPath('.agents/skills/from-claude')).toBeNull()
    expect(await side.statPath('skills')).toBeNull()

    side.deleteBot()
    await rm(side.home, { recursive: true, force: true })
    side.wiring.turnContext.turnReplied?.('side-claude', 'turn-3', emptyReadItems)
    expect(side.wiring.turnContext.beforeHandover?.('side-claude')).toBeNull()
    expect(await lstat(side.home).catch(() => null)).toBeNull()

    const look = await setupSession({
      id: 'bot-skip',
      agent: 'antigravity',
      sessionId: 'look-session',
      platform: 'win32',
      lookAround: true
    })
    await writeSkill(look.home, 'untouched', '# no sync')
    await look.handOverTurn('look-1', 'look')
    look.wiring.turnContext.turnReplied?.('look-session', 'turn-look', emptyReadItems)
    expect(look.wiring.turnContext.beforeHandover?.('look-session')).toBeNull()
    expect(await look.statPath('.agents/skills/untouched')).toBeNull()

    for (const cfg of [
      {
        id: 'bot-mac',
        agent: 'antigravity' as const,
        sessionId: 'mac-1',
        platform: 'darwin' as const
      },
      {
        id: 'bot-claude',
        agent: 'claude' as const,
        sessionId: 'claude-1',
        platform: 'win32' as const
      }
    ]) {
      const ctx = await setupSession(cfg)
      await writeSkill(ctx.home, 'live', '# via link')
      await ctx.handOverTurn('m1', 'hi')
      ctx.wiring.turnContext.turnReplied?.(cfg.sessionId, 't1', emptyReadItems)
      expect(ctx.wiring.turnContext.beforeHandover?.(cfg.sessionId)).toBeNull()
      expect((await ctx.statPath('.agents/skills'))?.isSymbolicLink()).toBe(true)
      expect(await ctx.statPath('.orca/bot-skill-copies.json')).toBeNull()
    }
  })
})
