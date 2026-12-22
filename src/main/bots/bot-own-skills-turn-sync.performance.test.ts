// Perf contracts for STA-29799 (regression from PR #68383):
// - Unchanged Windows Antigravity bot replies, steers, and queued follow-ups must perform
//   zero skill-tree walks, zero stat fingerprints, zero directory listings, and zero per-skill lstats
//   (at most 1 O(1) root-identity stat on skills/ per reply).
// - Delivery (`rideAlong.claim`) for queued turns, steers, and follow-ups must never block
//   waiting on an in-flight own-skills copy sync.
// - Editing 1 of K skills must scope the copy sync to only that skill rather than walking all K.
// The first and the last also hold when skills/ links to a folder elsewhere (issue #48777).
import type * as FsModule from 'node:fs'
import type * as FsPromisesModule from 'node:fs/promises'
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as OpenDirectoryModule from '../../shared/open-directory'
import type * as BotOwnSkillsModule from './bot-own-skills'
import type * as SkillCopyTreeModule from './bot-skill-copy-tree'

const counts = vi.hoisted(
  (): {
    linkCalls: number
    fingerprints: number
    fullDigests: number
    dirOpens: number
    otherSkillDirOpens: number
    readdirCalls: number
    skillsRootReaddirCalls: number
    perSkillLstatCalls: number
    skillsRootStatCalls: number
    trackedHomes: string[]
    blockNextLink: boolean
    releaseBlockedLink: (() => void) | null
    lastLinkDone: Promise<void> | null
  } => ({
    linkCalls: 0,
    fingerprints: 0,
    fullDigests: 0,
    dirOpens: 0,
    otherSkillDirOpens: 0,
    readdirCalls: 0,
    skillsRootReaddirCalls: 0,
    perSkillLstatCalls: 0,
    skillsRootStatCalls: 0,
    trackedHomes: [],
    blockNextLink: false,
    releaseBlockedLink: null,
    lastLinkDone: null
  })
)

const normalizeTrackPath = (target: string): string => {
  const slash = target.replaceAll('\\', '/')
  return process.platform === 'win32' ? slash.toLowerCase() : slash
}

const classifySkillsPath = (target: string): 'none' | 'root' | 'nested' => {
  if (counts.trackedHomes.length === 0) {
    return 'none'
  }
  const normalized = normalizeTrackPath(target)
  for (const homeNorm of counts.trackedHomes) {
    const ownNorm = `${homeNorm}/skills`
    const agentNorm = `${homeNorm}/.agents/skills`
    if (normalized === ownNorm) {
      return 'root'
    }
    if (
      normalized.startsWith(`${ownNorm}/`) ||
      normalized === agentNorm ||
      normalized.startsWith(`${agentNorm}/`)
    ) {
      return 'nested'
    }
  }
  return 'none'
}

const resetCounts = () => {
  counts.linkCalls = 0
  counts.fingerprints = 0
  counts.fullDigests = 0
  counts.dirOpens = 0
  counts.otherSkillDirOpens = 0
  counts.readdirCalls = 0
  counts.skillsRootReaddirCalls = 0
  counts.perSkillLstatCalls = 0
  counts.skillsRootStatCalls = 0
  counts.lastLinkDone = null
}

// macOS can replay setup writes after measurement starts. Feed only the measured edit to the watcher.
let notifyEdit: FsModule.WatchListener<string> | undefined
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof FsModule>()
  if (process.platform !== 'darwin') {
    return fs
  }
  return {
    ...fs,
    watch(
      dir: string,
      options: FsModule.WatchOptionsWithStringEncoding,
      listener: FsModule.WatchListener<string>
    ) {
      if (classifySkillsPath(String(dir)) !== 'root') {
        return fs.watch(dir, options, listener)
      }
      notifyEdit = listener
      return fs.watch(dir, options)
    }
  }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromisesModule>()
  return {
    ...actual,
    readdir: vi.fn((...args: Parameters<typeof actual.readdir>) => {
      const target = String(args[0])
      const kind = classifySkillsPath(target)
      if (kind !== 'none') {
        counts.readdirCalls += 1
        const normalized = normalizeTrackPath(target)
        if (
          kind === 'root' ||
          counts.trackedHomes.some((homeNorm) => normalized === `${homeNorm}/.agents/skills`)
        ) {
          counts.skillsRootReaddirCalls += 1
        }
      }
      return actual.readdir(...args)
    }),
    lstat: vi.fn((...args: Parameters<typeof actual.lstat>) => {
      const kind = classifySkillsPath(String(args[0]))
      if (kind === 'root') {
        counts.skillsRootStatCalls += 1
      } else if (kind === 'nested') {
        counts.perSkillLstatCalls += 1
      }
      return actual.lstat(...args)
    }),
    stat: vi.fn((...args: Parameters<typeof actual.stat>) => {
      if (classifySkillsPath(String(args[0])) === 'root') {
        counts.skillsRootStatCalls += 1
      }
      return actual.stat(...args)
    })
  }
})

vi.mock('../../shared/open-directory', async (importOriginal) => {
  const actual = await importOriginal<typeof OpenDirectoryModule>()
  return {
    ...actual,
    openDirectory: vi.fn((...args: Parameters<typeof actual.openDirectory>) => {
      const target = String(args[0])
      if (classifySkillsPath(target) !== 'none') {
        counts.dirOpens += 1
        if (/skill-[1-9]/.test(target)) {
          counts.otherSkillDirOpens += 1
        }
      }
      return actual.openDirectory(...args)
    })
  }
})

vi.mock('./bot-skill-copy-tree', async (importOriginal) => {
  const actual = await importOriginal<typeof SkillCopyTreeModule>()
  return {
    ...actual,
    fingerprintSkillTree: vi.fn((...args: Parameters<typeof actual.fingerprintSkillTree>) => {
      counts.fingerprints += 1
      return actual.fingerprintSkillTree(...args)
    }),
    digestSkillTree: vi.fn((...args: Parameters<typeof actual.digestSkillTree>) => {
      counts.fullDigests += 1
      return actual.digestSkillTree(...args)
    })
  }
})

vi.mock('./bot-own-skills', async (importOriginal) => {
  const actual = await importOriginal<typeof BotOwnSkillsModule>()
  return {
    ...actual,
    linkBotOwnSkills: vi.fn((...args: Parameters<typeof actual.linkBotOwnSkills>) => {
      counts.linkCalls += 1
      const shouldBlock = counts.blockNextLink
      counts.blockNextLink = false
      const run = (async () => {
        if (shouldBlock) {
          await new Promise<void>((resolve) => {
            counts.releaseBlockedLink = resolve
          })
        }
        return await actual.linkBotOwnSkills(...args)
      })()
      counts.lastLinkDone = run.then(
        () => undefined,
        () => undefined
      )
      return run
    })
  }
})

import {
  getAppEnvironment,
  setAppEnvironment,
  type AppEnvironment
} from '../../shared/app-lifecycle/app-environment'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { AgentSessionHandoverContext } from '../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import { structuredAgentSessionRideAlong } from '../native-chat/agent-session-wire/structured-agent-session-ride-along'
import { initDataPath } from '../persistence/loading-store/user-data-path'
import { botHomeFolder, localBotHomeFilesystem } from './bot-home'
import { createBotMemoryRecord } from './bot-memory-record'
import { botStructuredSessionWiring } from './bot-structured-session-wiring'
import { NO_BOT_CHAT_JOURNAL } from './bot-turn-rows'
import { makeTestBot } from './bot.test-fixture'

const emptyReadItems = async () => ({ items: [], openerIds: new Map<string, string>(), head: 0 })
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ride-along reads only appendItem and reads.automationResultNotes.
const stubJournal = {
  appendItem: async () => ({ itemId: 'i', sequence: 1 }),
  reads: { automationResultNotes: async () => ({ items: [], submissions: [] }) }
} as unknown as AgentSessionHandoverContext['journal']

const makeSub = (clientMessageId: string, fence: number, queuedMessageId?: string) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ride-along reads only clientMessageId, fence, source, and queuedMessageId.
  ({
    clientMessageId,
    fence,
    ...(queuedMessageId ? { queuedMessageId } : {}),
    source: { kind: 'composer' }
  }) as unknown as Parameters<typeof structuredAgentSessionRideAlong>[1]

async function writeSkillWithFiles(home: string, name: string, extraFiles: number): Promise<void> {
  const dir = join(home, 'skills', name)
  await mkdir(dir, { recursive: true })
  await writeFile(
    join(dir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: Skill ${name}\n---\nSteps for ${name}.\n`,
    'utf8'
  )
  for (let f = 0; f < extraFiles; f += 1) {
    await writeFile(join(dir, `note-${f}.txt`), `${name}-file-${f}-v1\n`, 'utf8')
  }
}

describe('bot own-skills turn sync performance contracts (STA-29799)', () => {
  let root: string
  let previousEnv: AppEnvironment
  let disposeWiring: (() => void) | undefined

  beforeEach(async () => {
    resetCounts()
    counts.blockNextLink = false
    counts.releaseBlockedLink = null
    previousEnv = getAppEnvironment()
    root = await mkdtemp(join(tmpdir(), 'orca-bot-own-skills-turn-perf-'))
    const userData = join(root, 'userData')
    await mkdir(userData, { recursive: true })
    setAppEnvironment({ ...previousEnv, getPath: () => userData, getAppPath: () => userData })
    initDataPath()
  })

  afterEach(async () => {
    counts.releaseBlockedLink?.()
    counts.releaseBlockedLink = null
    await counts.lastLinkDone?.catch(() => {})
    counts.lastLinkDone = null
    counts.trackedHomes = []
    notifyEdit = undefined
    disposeWiring?.()
    disposeWiring = undefined
    vi.restoreAllMocks()
    setAppEnvironment(previousEnv)
    initDataPath()
    await rm(root, { recursive: true, force: true })
  })

  async function setupBotWith10Skills(
    id: string,
    opts?: { withForeignLink?: boolean; linkedSkills?: boolean }
  ) {
    const bot = makeTestBot({ id, folder: id, agent: 'antigravity' })
    const home = botHomeFolder(bot)
    await mkdir(home, { recursive: true })
    const realHome = await realpath(home)
    counts.trackedHomes = [...new Set([normalizeTrackPath(home), normalizeTrackPath(realHome)])]
    if (opts?.linkedSkills) {
      const shared = join(root, 'shared')
      await mkdir(join(shared, 'skills'), { recursive: true })
      await symlink(
        join(shared, 'skills'),
        join(home, 'skills'),
        process.platform === 'win32' ? 'junction' : 'dir'
      )
      counts.trackedHomes.push(normalizeTrackPath(await realpath(shared)))
    }
    await writeFile(join(home, 'SOUL.md'), '# Bot\n')
    for (let i = 0; i < 10; i += 1) {
      await writeSkillWithFiles(home, `skill-${i}`, 9)
    }
    if (opts?.withForeignLink) {
      const external = join(root, 'external-foreign')
      await mkdir(external, { recursive: true })
      await writeFile(
        join(external, 'SKILL.md'),
        '---\nname: foreign\ndescription: Ext\n---\n',
        'utf8'
      )
      await writeSkillWithFiles(home, 'foreign', 0)
      await mkdir(join(home, '.agents/skills'), { recursive: true })
      await symlink(
        external,
        join(home, '.agents/skills/foreign'),
        process.platform === 'win32' ? 'junction' : 'dir'
      )
    }
    if (process.platform === 'win32') {
      // ast-grep-ignore: test-no-real-time-wait -- advance past the 20 ms Windows attach margin + 15.6 ms NTFS tick before fs.watch attaches
      await new Promise((resolve) => setTimeout(resolve, 60))
    }
    const wiring = botStructuredSessionWiring({
      store: () => ({ getBots: () => [bot], getRepos: () => [], getSettings: () => ({}) }),
      bots: {
        endFirstRun: async () => {},
        memory: createBotMemoryRecord(localBotHomeFilesystem),
        setHome: async () => bot,
        homeCleared: async () => {}
      },
      chats: NO_BOT_CHAT_JOURNAL,
      work: { turnNote: async () => null, handedOver: () => {}, turnEnded: () => {} },
      lookAround: {
        botOfLook: () => null,
        botOfTidyUp: () => null,
        lookTurnIsQuiet: () => false
      },
      turnReplied: () => {},
      platform: 'win32'
    })
    disposeWiring = () => wiring.turnContext.dispose?.()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: launch/instructions wiring reads only these fields.
    const record = {
      sessionId: id,
      provider: 'antigravity',
      location: {
        kind: 'local',
        workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
        wslDistro: null
      },
      providerHandleChain: [],
      instructionsKey: null
    } as unknown as AgentSessionRecord
    // Settle initial mtimes past the 2s racy-stat window so cached paths are active.
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10_000)
    await wiring.prepareSessionLaunch(record, home)
    await wiring.resolveSessionInstructions(record, home, null, false)
    if (process.platform === 'win32') {
      // ast-grep-ignore: test-no-real-time-wait -- proving no spurious post-launch sync fires past the 25 ms debounce window on Windows IOCP
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(counts.linkCalls).toBe(1)
    }
    const editSkill = async (content: string) => {
      const relative = 'skill-0/note-0.txt'
      await writeFile(join(home, 'skills', relative), content, 'utf8')
      notifyEdit?.('change', relative)
    }
    const claimTurn = async (
      msgId: string,
      fence: number,
      opts?: { steerTurnId?: string; queuedMessageId?: string }
    ) => {
      const rideAlong = structuredAgentSessionRideAlong(
        { sessionId: id, journal: stubJournal, turnContext: wiring.turnContext },
        makeSub(msgId, fence, opts?.queuedMessageId),
        { kind: 'message', role: 'user', blocks: [{ type: 'text', text: msgId }] }
      )
      const scope = opts?.steerTurnId
        ? ({ kind: 'turn', turnItemId: opts.steerTurnId } as const)
        : AGENT_JOURNAL_THREAD_SCOPE
      await rideAlong.claim(fence, scope)
      await rideAlong.taken(fence)
    }
    return {
      home,
      editSkill,
      claimTurn,
      reply: (turnId: string) => wiring.turnContext.turnReplied?.(id, turnId, emptyReadItems)
    }
  }

  it('performs zero skill walks and zero per-skill stats on unchanged replies, steers, and queued turns', async () => {
    // Include a user-owned foreign symlink in .agents/skills to prove it never forces per-reply walks.
    const s = await setupBotWith10Skills('bot-perf-clean', { withForeignLink: true })
    resetCounts()

    // 5 clean replies + 3 steers + 2 queued follow-ups with zero skill edits.
    for (let i = 1; i <= 5; i += 1) {
      await s.claimTurn(`turn-${i}`, i)
      if (i <= 3) {
        await s.claimTurn(`steer-${i}`, i, { steerTurnId: `t-${i}` })
      }
      if (i <= 2) {
        await s.claimTurn(`queued-${i}`, i, { queuedMessageId: `q-${i}` })
      }
      s.reply(`t-${i}`)
    }
    // Wait for any background identity probes to settle.
    await new Promise((resolve) => setImmediate(resolve))

    expect({
      linkCalls: counts.linkCalls,
      fingerprints: counts.fingerprints,
      fullDigests: counts.fullDigests,
      dirOpens: counts.dirOpens,
      readdirCalls: counts.readdirCalls,
      perSkillLstatCalls: counts.perSkillLstatCalls
    }).toEqual({
      linkCalls: 0,
      fingerprints: 0,
      fullDigests: 0,
      dirOpens: 0,
      readdirCalls: 0,
      perSkillLstatCalls: 0
    })
    // O(1) root identity probe on skills/: at most 1 per reply, 0 on steers/queued turns.
    expect(counts.skillsRootStatCalls).toBeLessThanOrEqual(5)
  })

  it('never blocks queued turns, steers, or follow-ups on an in-flight skill copy sync', async () => {
    const s = await setupBotWith10Skills('bot-perf-nonblocking')
    resetCounts()

    // Stall the next background copy sync indefinitely while triggering a real skill edit.
    counts.blockNextLink = true
    await s.editSkill('edited-while-stalled\n')
    s.reply('t-edit')

    // Wait until the stalled sync is actually in flight.
    await vi.waitFor(() => {
      expect(counts.releaseBlockedLink).not.toBeNull()
    })

    // Freeze setTimeout so any 2s delivery wait timer can never silently time out and mask a block.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      await Promise.all([
        s.claimTurn('steer-during-sync', 2, { steerTurnId: 't-edit' }),
        s.claimTurn('queued-during-sync', 3, { queuedMessageId: 'q-1' }),
        s.claimTurn('followup-during-sync', 4)
      ])
      expect(counts.releaseBlockedLink).not.toBeNull()
    } finally {
      vi.useRealTimers()
      counts.releaseBlockedLink?.()
      counts.releaseBlockedLink = null
      await counts.lastLinkDone?.catch(() => {})
    }
  })

  it('scopes a single-skill edit to only that skill without walking the other K-1 skills', async () => {
    const s = await setupBotWith10Skills('bot-perf-scoped')
    resetCounts()

    await s.editSkill('scoped-v2\n')
    s.reply('t-scoped')

    // Wait for both the published file and full linkBotOwnSkills completion (including backup retirement).
    await vi.waitFor(async () => {
      expect(counts.linkCalls).toBeGreaterThanOrEqual(1)
      await counts.lastLinkDone
      const copied = await readFile(join(s.home, '.agents/skills/skill-0/note-0.txt'), 'utf8')
      expect(copied).toBe('scoped-v2\n')
    })

    // Must NOT enumerate skills/ or .agents/skills, or walk any of the other 9 unchanged skills.
    // On Windows, openDirectory() delegates to readdir() internally (#50875), so the 7 skill-0 opens use readdir.
    expect(counts.skillsRootReaddirCalls).toBe(0)
    expect(counts.readdirCalls).toBe(process.platform === 'win32' ? 7 : 0)
    expect(counts.otherSkillDirOpens).toBe(0)
    expect(counts.fingerprints).toBe(3)
    expect(counts.dirOpens).toBe(7)
  })

  it('walks only the edited skill across unchanged replies and an edit behind a linked skills/', async () => {
    const s = await setupBotWith10Skills('bot-perf-linked', { linkedSkills: true })
    resetCounts()

    for (let i = 1; i <= 5; i += 1) {
      s.reply(`t-${i}`)
    }
    await s.editSkill('linked-v2\n')
    s.reply('t-edit')
    await vi.waitFor(async () => {
      await counts.lastLinkDone
      const copied = await readFile(join(s.home, '.agents/skills/skill-0/note-0.txt'), 'utf8')
      expect(copied).toBe('linked-v2\n')
    })

    expect(counts.skillsRootReaddirCalls).toBe(0)
    expect(counts.otherSkillDirOpens).toBe(0)
    expect(counts.fingerprints).toBe(3)
    expect(counts.dirOpens).toBe(7)
  })
})
