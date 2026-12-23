import type * as FsModule from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const watchControl = vi.hoisted(
  (): {
    failAttach: boolean
    lastWatcher: FsModule.FSWatcher | null
    notify?: FsModule.WatchListener<string>
  } => ({
    failAttach: false,
    lastWatcher: null
  })
)

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof FsModule>()
  return {
    ...actual,
    watch(
      dir: FsModule.PathLike,
      options: FsModule.WatchOptionsWithStringEncoding,
      listener: FsModule.WatchListener<string>
    ) {
      if (watchControl.failAttach) {
        throw Object.assign(new Error('watch unavailable'), { code: 'EMFILE' })
      }
      // FSEvents can delay or coalesce edits. Feed the Windows test its edits directly on macOS.
      const simulated = process.platform === 'darwin'
      const watcher = actual.watch(dir, options, simulated ? undefined : listener)
      watchControl.notify = simulated ? listener : undefined
      watchControl.lastWatcher = watcher
      return watcher
    }
  }
})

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
import { linkBotOwnSkills } from './bot-own-skills'
import { suspendBotOwnSkillsSync } from './bot-own-skills-suspend'
import { isWindowsAccessOnlyStat } from './bot-own-skills-watch'
import { createBotSkillsWatchEntry } from './bot-own-skills-watch-store'
import { readManagedSkillCopies } from './bot-skill-copy-manifest'
import { recoverPendingSkillCopyBackups } from './bot-skill-copy-recovery'
import { pruneOrphanedSkillCopies } from './bot-skill-copy-staging-guard'
import { botStructuredSessionWiring } from './bot-structured-session-wiring'
import { NO_BOT_CHAT_JOURNAL } from './bot-turn-rows'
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
  const disposers: (() => void)[] = []

  beforeEach(async () => {
    watchControl.failAttach = false
    watchControl.lastWatcher = null
    previousEnv = getAppEnvironment()
    root = await mkdtemp(join(tmpdir(), 'orca-bot-own-skills-turn-sync-'))
    const userData = join(root, 'userData')
    await mkdir(userData, { recursive: true })
    setAppEnvironment({ ...previousEnv, getPath: () => userData, getAppPath: () => userData })
    initDataPath()
  })

  afterEach(async () => {
    while (disposers.length > 0) {
      disposers.pop()?.()
    }
    watchControl.failAttach = false
    watchControl.lastWatcher = null
    watchControl.notify = undefined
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
        setHome: async () => bot,
        homeCleared: async () => {}
      },
      chats: NO_BOT_CHAT_JOURNAL,
      work: { turnNote: async () => null, handedOver: noop, turnEnded: noop },
      lookAround: {
        botOfLook: (sid) => (opts.lookAround && sid === id ? bot.id : null),
        botOfTidyUp: () => null,
        lookTurnIsQuiet: () => false
      },
      turnReplied: noop,
      platform
    })
    const dispose = () => wiring.turnContext.dispose?.()
    disposers.push(dispose)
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
      o?: { accept?: boolean; steerTurnId?: string }
    ) => {
      const rideAlong = structuredAgentSessionRideAlong(
        { sessionId: id, journal: stubJournal, turnContext: wiring.turnContext },
        makeSub(msgId, fence),
        { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
      )
      const scope = o?.steerTurnId
        ? ({ kind: 'turn', turnItemId: o.steerTurnId } as const)
        : AGENT_JOURNAL_THREAD_SCOPE
      await rideAlong.claim(fence, scope)
      if (o?.accept !== false) {
        await rideAlong.taken(fence)
      }
    }
    return {
      botId: bot.id,
      home,
      dispose,
      handOverTurn,
      reply: (turnId: string) => wiring.turnContext.turnReplied?.(id, turnId, emptyReadItems),
      compact: () => wiring.turnContext.compacted?.(id),
      generation: () => wiring.turnContext.compactionGeneration?.(id),
      setExternal: (value: boolean) => (external = value),
      readCopy: (name: string, file = 'SKILL.md') =>
        readFile(join(home, '.agents/skills', name, file), 'utf8'),
      statPath: (rel: string) => lstat(join(home, rel)).catch(() => null),
      deleteBot: () => (bots = [])
    }
  }

  it('forwards ordinary turn state and skill sync while isolating an external session', async () => {
    watchControl.failAttach = true
    const s = await setupSession('bot-a2a-boundary')
    await s.handOverTurn('m1', 'edit skills')
    await writeSkill(s.home, 'new-skill', '# owner skill')
    s.compact()
    expect(s.generation()).toBe(1)

    s.setExternal(true)
    s.compact()
    expect(s.generation()).toBe(0)
    s.reply('external')
    expect(await s.statPath('.agents/skills/new-skill')).toBeNull()

    s.setExternal(false)
    expect(s.generation()).toBe(1)
    s.reply('ordinary')
    await vi.waitFor(async () => {
      expect(await s.readCopy('new-skill')).toContain('# owner skill')
    })
  })

  it('syncs created, edited (including nested files), deleted, and swapped skills/ folders', async () => {
    const s = await setupSession('bot-agy', {
      initialSkills: { existing: '# v1', doomed: '# bye' }
    })
    expect((await s.statPath('.agents/skills'))?.isSymbolicLink()).toBe(false)
    expect(await s.readCopy('existing')).toContain('# v1')

    await s.handOverTurn('m1', 'create skills', 1)
    await writeSkill(s.home, 'created', '# new skill')
    await writeSkill(s.home, 'existing', '# v2')
    await mkdir(join(s.home, 'skills/existing/references'), { recursive: true })
    await writeFile(join(s.home, 'skills/existing/references/guide.md'), 'nested v2\n', 'utf8')
    await rm(join(s.home, 'skills/doomed'), { recursive: true, force: true })
    watchControl.notify?.('rename', 'created/SKILL.md')
    watchControl.notify?.('change', 'existing/SKILL.md')
    watchControl.notify?.('rename', 'existing/references/guide.md')
    watchControl.notify?.('rename', 'doomed')
    s.reply('t1')
    await s.handOverTurn('m2', '/created', 2)

    await vi.waitFor(async () => {
      expect(await s.readCopy('created')).toContain('# new skill')
      expect(await s.readCopy('existing')).toContain('# v2')
      expect(await s.readCopy('existing', 'references/guide.md')).toBe('nested v2\n')
      expect(await s.statPath('.agents/skills/doomed')).toBeNull()
    })
    expect((await s.statPath('.agents/skills'))?.isSymbolicLink()).toBe(false)
    expect((await s.statPath('.agents/skills/created'))?.isSymbolicLink()).toBe(false)

    // Swapping skills/ in place (mv skills skills.bak && mkdir skills) is detected on reply.
    await rename(join(s.home, 'skills'), join(s.home, 'skills.bak'))
    await writeSkill(s.home, 'swapped', '# fresh folder')
    s.reply('t2')
    await vi.waitFor(async () => {
      expect(await s.readCopy('swapped')).toContain('# fresh folder')
      expect(await s.statPath('.agents/skills/created')).toBeNull()
    })
  })

  it('refreshes copies from non-Antigravity side chats, handles deletion/recreation, and gates read-only/other hosts', async () => {
    const side = await setupSession('bot-side', { provider: 'claude' })
    await writeSkill(side.home, 'from-claude', '# shared')
    watchControl.notify?.('rename', 'from-claude/SKILL.md')
    side.reply('t1')
    await vi.waitFor(async () => {
      expect((await side.statPath('.agents/skills'))?.isSymbolicLink()).toBe(false)
      expect(await side.readCopy('from-claude')).toContain('# shared')
    })

    // Deleting skills/ prunes managed copies without recreating skills/.
    await rm(join(side.home, 'skills'), { recursive: true, force: true })
    side.reply('t2')
    await vi.waitFor(async () => {
      expect(await side.statPath('.agents/skills/from-claude')).toBeNull()
    })
    expect(await side.statPath('skills')).toBeNull()

    // Recreating skills/ later resumes syncing.
    await writeSkill(side.home, 'reborn', '# back')
    side.reply('t2b')
    await vi.waitFor(async () => {
      expect(await side.readCopy('reborn')).toContain('# back')
    })

    // Production deletion order: drain any concurrent link pass, suspend sync + removeTree BEFORE
    // removing the bot record, and verify a link pass started during suspension never recreates home.
    const inFlightLink = linkBotOwnSkills(side.home, { agent: 'antigravity', platform: 'win32' })
    await suspendBotOwnSkillsSync(side.botId, side.home, async () => {
      await rm(side.home, { recursive: true, force: true })
      await linkBotOwnSkills(side.home, { agent: 'antigravity', platform: 'win32' })
      side.deleteBot()
    })
    await inFlightLink
    side.reply('t3')
    expect(await lstat(side.home).catch(() => null)).toBeNull()

    const look = await setupSession('bot-skip', { lookAround: true })
    await writeSkill(look.home, 'untouched', '# no sync')
    await look.handOverTurn('l1', 'look')
    look.reply('tl')
    expect(await look.statPath('.agents/skills/untouched')).toBeNull()

    for (const [id, opts] of [
      ['bot-mac', { platform: 'darwin' as const }],
      ['bot-cl', { agent: 'claude' as const }]
    ] as const) {
      const ctx = await setupSession(id, opts)
      await writeSkill(ctx.home, 'live', '# via link')
      await ctx.handOverTurn('m1', 'hi')
      ctx.reply('t1')
      expect((await ctx.statPath('.agents/skills'))?.isSymbolicLink()).toBe(true)
      expect(await ctx.statPath('.orca/bot-skill-copies.json')).toBeNull()
    }
  })

  it('recovers from watch errors, unavailable watchers, transient manifest failures, and stops syncing after dispose', async () => {
    watchControl.failAttach = true
    const s = await setupSession('bot-fallback', { initialSkills: { base: '# v1' } })

    const realHome = await realpath(s.home)
    const waitForCommittedCopy = (body: string) =>
      vi.waitFor(async () => {
        expect(await s.readCopy('base')).toContain(body)
        // The directory swap makes the new file visible before the final manifest write.
        const manifest = await readManagedSkillCopies(s.home, realHome)
        const base = manifest.status === 'ok' ? manifest.entries.get('base') : undefined
        expect(base).toBeDefined()
        expect(base?.pendingBackup).toBeUndefined()
      })

    // While fs.watch is unavailable, turnReplied still syncs edits in the background.
    await writeSkill(s.home, 'base', '# fallback-v2')
    s.reply('t1')
    await waitForCommittedCopy('# fallback-v2')

    // Re-attaches when fs.watch becomes available, then recovers if the live watcher emits an error.
    watchControl.failAttach = false
    s.reply('t2')
    await vi.waitFor(() => {
      expect(watchControl.lastWatcher).not.toBeNull()
    })
    watchControl.lastWatcher?.emit('error', new Error('simulated watch failure'))
    await writeSkill(s.home, 'base', '# after-watch-error')
    s.reply('t3')
    await waitForCommittedCopy('# after-watch-error')

    // A transient manifest failure keeps the bot dirty and retries on the next reply once repaired.
    const manifestPath = join(s.home, '.orca', 'bot-skill-copies.json')
    const savedManifest = await readFile(manifestPath, 'utf8')
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await writeFile(manifestPath, '{corrupt', 'utf8')
      await writeSkill(s.home, 'base', '# after-manifest-retry')
      watchControl.notify?.('change', 'base/SKILL.md')
      s.reply('t4')
      await vi.waitFor(() => {
        expect(warnSpy).toHaveBeenCalledWith(
          '[bots] skill copy manifest unreadable; skipping sync',
          '.agents/skills'
        )
      })
      expect(await s.readCopy('base')).toContain('# after-watch-error')
      await writeFile(manifestPath, savedManifest, 'utf8')
      s.reply('t5')
      await waitForCommittedCopy('# after-manifest-retry')
    } finally {
      warnSpy.mockRestore()
    }

    // Dispose stops future watcher/reply syncs cleanly.
    s.dispose()
    await writeSkill(s.home, 'base', '# after-dispose')
    s.reply('t6')
    expect(await s.readCopy('base')).toContain('# after-manifest-retry')
  })

  it('drops Windows access-only reads without losing post-attach writes or looping on future mtimes', () => {
    const entry = createBotSkillsWatchEntry('bot-win-filter', '/tmp/bot')
    const attach = 1_800_000_000_000_000_000n
    entry.attachedAtNs = attach
    const stat = (times: { mtimeNs: bigint; ctimeNs: bigint; atimeNs: bigint; size?: bigint }) => ({
      isFile: () => true,
      isDirectory: () => false,
      dev: 1n,
      ino: 42n,
      size: times.size ?? 100n,
      mtimeNs: times.mtimeNs,
      ctimeNs: times.ctimeNs,
      atimeNs: times.atimeNs
    })

    // Pre-attach file read or delayed NTFS metadata flush (atime === ctime): dropped on first sight and repeat reads.
    const pre = attach - 100_000_000n
    const now = attach + 10_000_000n
    const futureMtime = attach + 60_000_000_000n
    const preRead = stat({ mtimeNs: futureMtime, ctimeNs: pre, atimeNs: attach + 1_000_000n })
    expect(isWindowsAccessOnlyStat(entry, 'a\\SKILL.md', preRead, now)).toBe(true)
    expect(isWindowsAccessOnlyStat(entry, 'a\\SKILL.md', preRead, now)).toBe(true)
    const preNtfsFlush = stat({ mtimeNs: pre, ctimeNs: pre, atimeNs: pre })
    expect(isWindowsAccessOnlyStat(entry, 'flush\\SKILL.md', preNtfsFlush, now)).toBe(true)

    // Backward wall-clock step or missing ctime (FAT/exFAT 0n or libuv's 1240428288s wrap): never dropped.
    expect(isWindowsAccessOnlyStat(entry, 'clock\\SKILL.md', preRead, attach - 50_000_000n)).toBe(
      false
    )
    const zeroCtime = stat({ mtimeNs: pre, ctimeNs: 0n, atimeNs: attach + 1_000_000n })
    expect(isWindowsAccessOnlyStat(entry, 'fat0\\SKILL.md', zeroCtime, now)).toBe(false)
    expect(isWindowsAccessOnlyStat(entry, 'fat0\\SKILL.md', zeroCtime, now)).toBe(false)
    const wrappedFatCtime = stat({
      mtimeNs: attach + 5_000_000n,
      ctimeNs: 1_240_428_288_000_000_000n,
      atimeNs: attach + 6_000_000n
    })
    expect(isWindowsAccessOnlyStat(entry, 'fat32\\SKILL.md', wrappedFatCtime, now)).toBe(false)
    expect(isWindowsAccessOnlyStat(entry, 'fat32\\SKILL.md', wrappedFatCtime, now)).toBe(false)

    // Unseen file written in place after attach and immediately read before lstat runs: never dropped.
    const postWrite = attach + 5_000_000n
    const postWriteThenRead = stat({
      mtimeNs: postWrite,
      ctimeNs: postWrite,
      atimeNs: postWrite + 1_000_000n
    })
    expect(
      isWindowsAccessOnlyStat(entry, 'b\\note.txt', postWriteThenRead, postWrite + 3_000_000n)
    ).toBe(false)
    // Same-tick same-size rewrite whose lstat lands >20 ms later is still kept even if read in between.
    const lateRewriteRead = stat({
      mtimeNs: postWrite,
      ctimeNs: postWrite,
      atimeNs: postWrite + 24_000_000n
    })
    expect(
      isWindowsAccessOnlyStat(entry, 'b\\note.txt', lateRewriteRead, postWrite + 25_000_000n)
    ).toBe(false)
    // Post-attach delayed NTFS flush (atime === ctime) once prior.seenAtNs is past the 20 ms tick is dropped.
    const postFlush = stat({ mtimeNs: postWrite, ctimeNs: postWrite, atimeNs: postWrite })
    expect(isWindowsAccessOnlyStat(entry, 'c\\note.txt', postFlush, postWrite + 25_000_000n)).toBe(
      false
    )
    expect(isWindowsAccessOnlyStat(entry, 'c\\note.txt', postFlush, postWrite + 30_000_000n)).toBe(
      true
    )
    // Later-tick pure read (including duplicate events) is dropped.
    const laterNow = postWrite + 40_000_000n
    const laterRead = stat({
      mtimeNs: postWrite,
      ctimeNs: postWrite,
      atimeNs: postWrite + 30_000_000n
    })
    expect(isWindowsAccessOnlyStat(entry, 'b\\note.txt', laterRead, laterNow)).toBe(true)
    expect(isWindowsAccessOnlyStat(entry, 'b\\note.txt', laterRead, laterNow)).toBe(true)
    // Subsequent edit with changed size/mtime triggers again.
    const edited = stat({
      size: 105n,
      mtimeNs: postWrite + 50_000_000n,
      ctimeNs: postWrite + 50_000_000n,
      atimeNs: postWrite + 60_000_000n
    })
    expect(isWindowsAccessOnlyStat(entry, 'b\\note.txt', edited, postWrite + 60_000_000n)).toBe(
      false
    )
  })

  it('never reports incomplete on a user-owned .agents/skills file during recovery or prune', async () => {
    const home = join(root, 'user-owned-agents-skills')
    await mkdir(join(home, '.agents'), { recursive: true })
    await writeFile(join(home, '.agents', 'skills'), 'user-owned file', 'utf8')
    const realHome = await realpath(home)
    const agentSkillsDir = join(realHome, '.agents', 'skills')
    const onIncomplete = vi.fn()
    const recorded = new Map([
      [
        'gone-with-backup',
        {
          digest: 'a'.repeat(64),
          pendingBackup: '.gone-with-backup.orca-old-1-uuid',
          cleanupBackups: [
            {
              name: '.gone-with-backup.orca-old-0-uuid',
              status: 'unverified' as const,
              digest: 'b'.repeat(64)
            }
          ]
        }
      ],
      ['gone-orphan', { digest: 'c'.repeat(64) }]
    ])

    await recoverPendingSkillCopyBackups({
      home,
      realHome,
      agentSkillsDir,
      recorded,
      platform: 'win32',
      onIncomplete
    })
    await pruneOrphanedSkillCopies({
      home,
      realHome,
      agentSkillsDir,
      recorded,
      activeKeys: new Set(),
      platform: 'win32',
      onIncomplete
    })
    expect(onIncomplete).not.toHaveBeenCalled()
  })
})
