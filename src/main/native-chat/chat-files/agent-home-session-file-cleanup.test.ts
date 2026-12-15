import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  SHARED_TOOL_PROCESS_BOT_FIELD,
  SHARED_TOOL_PROCESS_VISUALS_PROMPT_FIELD,
  TOPO_AGENT_SESSION_TOOL_TOKEN_ENV
} from '../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import { createAgentHomeSessionFileEntry } from './agent-home-session-file-cleanup'
import { createChatFileCleanup, type ChatFileCleanupRecord } from './chat-file-cleanup'

const tempRoots: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempRoots.push(dir)
  return dir
}

afterEach(() => {
  while (tempRoots.length > 0) {
    rmSync(tempRoots.pop()!, { recursive: true, force: true })
  }
})

const silentLogger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn()
}

function makeTopoSessionJson(
  userData: string,
  token: string,
  extra: Record<string, string | null> = {}
): string {
  return JSON.stringify({
    TOPO_STRUCTURED_SESSION: '1',
    TOPO_USER_DATA_PATH: userData,
    TOPO_AGENT_SESSION_ID: null,
    [TOPO_AGENT_SESSION_TOOL_TOKEN_ENV]: token,
    ...extra
  })
}

function checksumTree(root: string, excludeDirName?: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (dir: string, rel: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    )) {
      if (excludeDirName && entry.name === excludeDirName) {
        continue
      }
      const full = join(dir, entry.name)
      const relPath = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        walk(full, relPath)
      } else if (entry.isFile()) {
        out[relPath] = createHash('sha256').update(readFileSync(full)).digest('hex')
      }
    }
  }
  walk(root, '')
  return out
}

function makeHermesRecord(sessionId: string, homePath: string): ChatFileCleanupRecord {
  return {
    sessionId,
    provider: 'hermes',
    accountHome: { variable: 'HERMES_HOME', path: homePath },
    lease: {
      sessionId,
      runtimeKind: 'native',
      runtimeFence: 1,
      unreconciled: false,
      claimStatus: 'released',
      ownerProcess: null,
      reservedSpawnToken: null,
      handoffStage: null,
      handoffOperationId: null,
      provenHandleLinkId: null,
      deathEvidence: null,
      lastRenewedAt: 0,
      leaseDeadlineAt: 0,
      claimKeyId: 'test-claim'
    }
  }
}

describe('agent-home session file cleanup ownership boundary', () => {
  it('removes only dead Topo-shaped files for this userData and leaves all foreign, live, symlink, other-install, and sibling files untouched', async () => {
    const root = makeTempDir('topo-agent-home-cleanup-')
    const fakeHome = join(root, 'home')
    const stateDir = join(root, 'topo-userdata')
    const otherUserData = join(root, 'other-topo-userdata')
    const externalTarget = join(root, 'external-secret.json')
    mkdirSync(stateDir, { recursive: true })
    writeFileSync(externalTarget, makeTopoSessionJson(stateDir, 'dead-symlink-token'))

    const hermesHome = join(fakeHome, '.hermes')
    const hermesSessions = join(hermesHome, 'topo-sessions')
    const hermesProfileSessions = join(hermesHome, 'profiles', 'work', 'topo-sessions')
    const customHermesHome = join(root, 'custom-hermes')
    const customHermesSessions = join(customHermesHome, 'topo-sessions')
    const agyHome = join(fakeHome, '.gemini', 'antigravity-cli')
    const agySessions = join(agyHome, 'topo-sessions')

    for (const dir of [hermesSessions, hermesProfileSessions, customHermesSessions, agySessions]) {
      mkdirSync(dir, { recursive: true })
    }

    // Sibling files (agent's own sign-ins, settings, conversations, transcripts)
    writeFileSync(join(hermesHome, 'config.yaml'), 'plugins:\n  topo-status:\n    enabled: true\n')
    writeFileSync(join(hermesHome, 'auth.json'), '{"token":"hermes-own-login"}')
    writeFileSync(join(hermesHome, 'profiles', 'work', 'config.yaml'), 'profile: work\n')
    writeFileSync(join(agyHome, 'oauth_creds.json'), '{"refresh_token":"agy-own-login"}')
    writeFileSync(join(agyHome, 'settings.json'), '{"theme":"dark"}')
    mkdirSync(join(agyHome, 'conversations'), { recursive: true })
    writeFileSync(join(agyHome, 'conversations', 'c1.pb'), 'conversation-bytes')

    const hermesSiblingsBefore = checksumTree(hermesHome, 'topo-sessions')
    const agySiblingsBefore = checksumTree(agyHome, 'topo-sessions')

    const nowMs = Date.UTC(2026, 11, 10, 12, 0, 0)
    const eightDaysAgo = new Date(nowMs - 8 * 86_400_000)
    const oneDayAgo = new Date(nowMs - 1 * 86_400_000)

    // Removable dead Topo files
    const deadHermes = join(hermesSessions, 'sess-dead-1.json')
    const deadHermesTmp = join(hermesSessions, 'sess-dead-2.json.abcdef012345.tmp')
    const deadProfile = join(hermesProfileSessions, 'sess-profile-dead.json')
    const deadCustom = join(customHermesSessions, 'sess-custom-dead.json')
    const deadAgy = join(agySessions, 'conv-agy-dead.json')
    const oldBotStub = join(hermesSessions, 'bot-old-stub.json')
    writeFileSync(
      deadHermes,
      makeTopoSessionJson(stateDir, 'tok-dead-1', {
        TOPO_CHAT_SCRATCH_DIR: '/scratch/dead-1',
        [SHARED_TOOL_PROCESS_VISUALS_PROMPT_FIELD]: '## Inline visuals'
      })
    )
    writeFileSync(deadHermesTmp, makeTopoSessionJson(stateDir, 'tok-dead-2'))
    writeFileSync(deadProfile, makeTopoSessionJson(stateDir, 'tok-dead-3'))
    writeFileSync(deadCustom, makeTopoSessionJson(stateDir, 'tok-dead-4'))
    writeFileSync(deadAgy, makeTopoSessionJson(stateDir, 'tok-dead-agy'))
    writeFileSync(oldBotStub, JSON.stringify({ [SHARED_TOOL_PROCESS_BOT_FIELD]: '1' }))
    utimesSync(oldBotStub, eightDaysAgo, eightDaysAgo)

    // Must be untouched: live/kept token, fresh bot stub, fresh crashed bot file, foreign shapes, other userData, symlinks, oversized, plugin mark
    const liveHermes = join(hermesSessions, 'sess-live.json')
    const freshBotStub = join(hermesSessions, 'bot-fresh-stub.json')
    const freshCrashedBot = join(hermesSessions, 'bot-crashed-fresh.json')
    const oldCrashedBot = join(hermesSessions, 'bot-crashed-old.json')
    const otherInstall = join(hermesSessions, 'sess-other-topo.json')
    const missingUserData = join(hermesSessions, 'sess-no-userdata.json')
    const foreignKey = join(hermesSessions, 'foreign-keys.json')
    const badJson = join(hermesSessions, 'corrupt.json')
    const emptyObj = join(hermesSessions, 'empty.json')
    const oversized = join(hermesSessions, 'oversized.json')
    const loadedMark = join(hermesSessions, '.loaded-12345')
    const nonMatchingName = join(hermesSessions, 'notes.txt')
    const symlinkFile = join(hermesSessions, 'sess-link.json')

    writeFileSync(liveHermes, makeTopoSessionJson(stateDir, 'tok-live'))
    writeFileSync(freshBotStub, JSON.stringify({ [SHARED_TOOL_PROCESS_BOT_FIELD]: '1' }))
    utimesSync(freshBotStub, oneDayAgo, oneDayAgo)
    writeFileSync(
      freshCrashedBot,
      makeTopoSessionJson(stateDir, 'tok-crashed-bot-fresh', {
        [SHARED_TOOL_PROCESS_BOT_FIELD]: '1'
      })
    )
    utimesSync(freshCrashedBot, oneDayAgo, oneDayAgo)
    writeFileSync(
      oldCrashedBot,
      makeTopoSessionJson(stateDir, 'tok-crashed-bot-old', {
        [SHARED_TOOL_PROCESS_BOT_FIELD]: '1'
      })
    )
    utimesSync(oldCrashedBot, eightDaysAgo, eightDaysAgo)
    writeFileSync(otherInstall, makeTopoSessionJson(otherUserData, 'tok-other-install'))
    writeFileSync(
      missingUserData,
      JSON.stringify({ [TOPO_AGENT_SESSION_TOOL_TOKEN_ENV]: 'tok-no-userdata' })
    )
    writeFileSync(
      foreignKey,
      JSON.stringify({
        TOPO_USER_DATA_PATH: stateDir,
        [TOPO_AGENT_SESSION_TOOL_TOKEN_ENV]: 'tok-foreign',
        userKey: 'keep'
      })
    )
    writeFileSync(badJson, '{not-json')
    writeFileSync(emptyObj, '{}')
    writeFileSync(
      oversized,
      makeTopoSessionJson(stateDir, 'tok-huge', { TOPO_PADDING: 'x'.repeat(65 * 1024) })
    )
    writeFileSync(loadedMark, 'gen-1')
    writeFileSync(nonMatchingName, makeTopoSessionJson(stateDir, 'tok-txt'))
    if (process.platform !== 'win32') {
      symlinkSync(externalTarget, symlinkFile)
    }

    const liveTokens = new Set(['tok-live'])
    const listRecords = (): ChatFileCleanupRecord[] => [
      makeHermesRecord('chat-custom', customHermesHome)
    ]
    const cleanup = createChatFileCleanup({
      stateDirectory: stateDir,
      listHeldSessionIds: () => ['chat-custom'],
      listRecords,
      getRecord: () => null,
      hasLiveChild: () => false,
      serialize: async (_id, task) => task(),
      deleteSessionCheckpoints: async () => undefined,
      logger: silentLogger,
      now: () => nowMs,
      extraEntries: [
        createAgentHomeSessionFileEntry({
          stateDirectory: stateDir,
          listRecords,
          homeDir: fakeHome,
          env: {},
          now: () => nowMs,
          isTokenLive: (token) => liveTokens.has(token)
        })
      ]
    })

    const result = await cleanup.sweep()
    expect(result.failed).toBe(0)
    expect(result.removed).toBe(7)

    // Dead Topo files removed; empty Antigravity topo-sessions dir removed; Hermes dirs kept
    expect(existsSync(deadHermes)).toBe(false)
    expect(existsSync(deadHermesTmp)).toBe(false)
    expect(existsSync(deadProfile)).toBe(false)
    expect(existsSync(deadCustom)).toBe(false)
    expect(existsSync(deadAgy)).toBe(false)
    expect(existsSync(oldBotStub)).toBe(false)
    expect(existsSync(oldCrashedBot)).toBe(false)
    expect(existsSync(agySessions)).toBe(false)
    expect(existsSync(hermesSessions)).toBe(true)
    expect(existsSync(hermesProfileSessions)).toBe(true)

    // Protected files untouched
    for (const kept of [
      liveHermes,
      freshBotStub,
      freshCrashedBot,
      otherInstall,
      missingUserData,
      foreignKey,
      badJson,
      emptyObj,
      oversized,
      loadedMark,
      nonMatchingName,
      externalTarget
    ]) {
      expect(existsSync(kept)).toBe(true)
    }
    if (process.platform !== 'win32') {
      expect(existsSync(symlinkFile)).toBe(true)
    }

    // Siblings byte-identical
    expect(checksumTree(hermesHome, 'topo-sessions')).toEqual(hermesSiblingsBefore)
    expect(checksumTree(agyHome, 'topo-sessions')).toEqual(agySiblingsBefore)
  })

  it('keeps Antigravity topo-sessions dir when another install file remains, and removes nothing on null roster or live-token race', async () => {
    const root = makeTempDir('topo-agent-home-edge-')
    const fakeHome = join(root, 'home')
    const stateDir = join(root, 'topo-userdata')
    const agySessions = join(fakeHome, '.gemini', 'antigravity-cli', 'topo-sessions')
    mkdirSync(stateDir, { recursive: true })
    mkdirSync(agySessions, { recursive: true })

    const deadAgy = join(agySessions, 'conv-dead.json')
    const otherAgy = join(agySessions, 'conv-other.json')
    writeFileSync(deadAgy, makeTopoSessionJson(stateDir, 'tok-dead'))
    writeFileSync(otherAgy, makeTopoSessionJson(join(root, 'other-topo'), 'tok-other'))

    // Null roster removes nothing
    const nullRosterCleanup = createChatFileCleanup({
      stateDirectory: stateDir,
      listHeldSessionIds: () => null,
      listRecords: () => null,
      getRecord: () => null,
      hasLiveChild: () => false,
      serialize: async (_id, task) => task(),
      deleteSessionCheckpoints: async () => undefined,
      logger: silentLogger,
      extraEntries: [
        createAgentHomeSessionFileEntry({
          stateDirectory: stateDir,
          listRecords: () => null,
          homeDir: fakeHome,
          env: {},
          isTokenLive: () => false
        })
      ]
    })
    expect((await nullRosterCleanup.sweep()).removed).toBe(0)
    expect(existsSync(deadAgy)).toBe(true)

    // Caller set not ready (e.g. kept daemon callers not yet adopted or newer daemon present) removes nothing
    const unreadyCleanup = createChatFileCleanup({
      stateDirectory: stateDir,
      listHeldSessionIds: () => [],
      listRecords: () => [],
      getRecord: () => null,
      hasLiveChild: () => false,
      serialize: async (_id, task) => task(),
      deleteSessionCheckpoints: async () => undefined,
      logger: silentLogger,
      extraEntries: [
        createAgentHomeSessionFileEntry({
          stateDirectory: stateDir,
          listRecords: () => [],
          homeDir: fakeHome,
          env: {},
          isCallerSetReady: async () => false,
          isTokenLive: () => false
        })
      ]
    })
    expect((await unreadyCleanup.sweep()).removed).toBe(0)
    expect(existsSync(deadAgy)).toBe(true)

    // Race: token becomes live between listing and removal -> file stays
    let calls = 0
    const racingCleanup = createChatFileCleanup({
      stateDirectory: stateDir,
      listHeldSessionIds: () => [],
      listRecords: () => [],
      getRecord: () => null,
      hasLiveChild: () => false,
      serialize: async (_id, task) => task(),
      deleteSessionCheckpoints: async () => undefined,
      logger: silentLogger,
      extraEntries: [
        createAgentHomeSessionFileEntry({
          stateDirectory: stateDir,
          listRecords: () => [],
          homeDir: fakeHome,
          env: {},
          isTokenLive: (token) => token === 'tok-dead' && ++calls > 1
        })
      ]
    })
    expect((await racingCleanup.sweep()).removed).toBe(0)
    expect(existsSync(deadAgy)).toBe(true)

    // Symlinked provider-home root is never scanned or unlinked through
    if (process.platform !== 'win32') {
      const realLinkedHome = join(root, 'linked-hermes-target')
      const linkedSessions = join(realLinkedHome, 'topo-sessions')
      mkdirSync(linkedSessions, { recursive: true })
      const linkedDeadFile = join(linkedSessions, 'sess-through-symlink.json')
      writeFileSync(linkedDeadFile, makeTopoSessionJson(stateDir, 'tok-linked-dead'))
      const symlinkedHome = join(root, 'symlinked-hermes-home')
      symlinkSync(realLinkedHome, symlinkedHome)
      const symlinkCleanup = createChatFileCleanup({
        stateDirectory: stateDir,
        listHeldSessionIds: () => ['chat-linked'],
        listRecords: () => [makeHermesRecord('chat-linked', symlinkedHome)],
        getRecord: () => null,
        hasLiveChild: () => false,
        serialize: async (_id, task) => task(),
        deleteSessionCheckpoints: async () => undefined,
        logger: silentLogger,
        extraEntries: [
          createAgentHomeSessionFileEntry({
            stateDirectory: stateDir,
            listRecords: () => [makeHermesRecord('chat-linked', symlinkedHome)],
            homeDir: join(root, 'empty-home'),
            env: {},
            isTokenLive: () => false
          })
        ]
      })
      expect((await symlinkCleanup.sweep()).removed).toBe(0)
      expect(existsSync(linkedDeadFile)).toBe(true)
    }

    // Normal sweep removes deadAgy, leaves otherAgy and non-empty agySessions dir
    const cleanup = createChatFileCleanup({
      stateDirectory: stateDir,
      listHeldSessionIds: () => [],
      listRecords: () => [],
      getRecord: () => null,
      hasLiveChild: () => false,
      serialize: async (_id, task) => task(),
      deleteSessionCheckpoints: async () => undefined,
      logger: silentLogger,
      extraEntries: [
        createAgentHomeSessionFileEntry({
          stateDirectory: stateDir,
          listRecords: () => [],
          homeDir: fakeHome,
          env: {},
          isTokenLive: () => false
        })
      ]
    })
    expect((await cleanup.sweep()).removed).toBe(1)
    expect(existsSync(deadAgy)).toBe(false)
    expect(existsSync(otherAgy)).toBe(true)
    expect(existsSync(agySessions)).toBe(true)
  })

  it('advances per-directory cursor across sweeps so dead files past 1000 unremovable entries are not stranded', async () => {
    const root = makeTempDir('topo-agent-home-cursor-')
    const fakeHome = join(root, 'home')
    const stateDir = join(root, 'topo-userdata')
    const hermesSessions = join(fakeHome, '.hermes', 'topo-sessions')
    mkdirSync(stateDir, { recursive: true })
    mkdirSync(hermesSessions, { recursive: true })

    const livePayload = makeTopoSessionJson(stateDir, 'tok-live')
    for (let i = 0; i < 1050; i += 1) {
      writeFileSync(join(hermesSessions, `a-live-${String(i).padStart(4, '0')}.json`), livePayload)
    }
    const deadFiles: string[] = []
    for (let i = 0; i < 30; i += 1) {
      const file = join(hermesSessions, `z-dead-${String(i).padStart(2, '0')}.json`)
      writeFileSync(file, makeTopoSessionJson(stateDir, `tok-dead-${i}`))
      deadFiles.push(file)
    }

    const cleanup = createChatFileCleanup({
      stateDirectory: stateDir,
      listHeldSessionIds: () => [],
      listRecords: () => [],
      getRecord: () => null,
      hasLiveChild: () => false,
      serialize: async (_id, task) => task(),
      deleteSessionCheckpoints: async () => undefined,
      logger: silentLogger,
      extraEntries: [
        createAgentHomeSessionFileEntry({
          stateDirectory: stateDir,
          listRecords: () => [],
          homeDir: fakeHome,
          env: {},
          isTokenLive: (token) => token === 'tok-live'
        })
      ]
    })

    // 3 sweeps deterministically cover all 1080 entries even on unsorted filesystems after removals shift indices.
    let totalRemoved = 0
    for (let s = 0; s < 3; s += 1) {
      totalRemoved += (await cleanup.sweep()).removed
    }
    expect(totalRemoved).toBe(30)
    for (const file of deadFiles) {
      expect(existsSync(file)).toBe(false)
    }
  })
})
