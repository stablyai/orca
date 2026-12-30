import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BOT_TEMP_DIR_ENV,
  classifyBotHomeEntry,
  isBotHomeKeepEntry,
  isSafePinnedHomeEntryName,
  togglePinnedHomeFile
} from '#shared/bots/temp-files/bot-temp-files'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { BotSchema } from '#shared/bot-types'
import { applyBotUpdates, BotUpdate } from '#shared/rpc-contract/bots-params'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { DESKTOP_RPC_CALLER } from '../../runtime/rpc/callers/rpc-caller-identity'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { BOT_TEMP_FILES_METHODS } from '../../runtime/rpc/methods/bots/temp-files/bots-temp-files'
import * as botHomeModule from '../workspaces/bot-home'
import * as botTempFolderModule from './bot-temp-folder'
import { resolveBotSessionEnv } from '../workspaces/bot-project-runtime-env'
import { botTempFolderFor, ensureBotTempFolder, removeBotTempFolder } from './bot-temp-folder'
import { runBotTempCleanup } from './bot-temp-cleanup-service'
import { BotTempCleanupScheduler } from './bot-temp-cleanup-scheduler'

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 11, 30, 12, 0, 0)

function makeErrno(code: string, message: string): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException = new Error(message)
  error.code = code
  return error
}

describe('bot temp folder & safe home-file clean-up', () => {
  let root: string
  let botsRoot: string
  let tempRoot: string
  let homeDir: string
  let tempDir: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-bot-temp-'))
    botsRoot = join(root, 'bots')
    tempRoot = join(root, 'app-data', 'bot-temp')
    homeDir = join(botsRoot, 'coordinator')
    tempDir = botTempFolderFor('bot-coord', tempRoot)
    await mkdir(homeDir, { recursive: true })
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await rm(root, { recursive: true, force: true })
  })

  describe('per-bot temp folder resolution & session env injection', () => {
    it('allocates a unique per-bot temp folder outside its home and exposes ORCA_BOT_TEMP_DIR', async () => {
      const dirA = botTempFolderFor('bot-a', tempRoot)
      const dirB = botTempFolderFor('bot-b', tempRoot)
      const traversalDir = botTempFolderFor('../escape/bot', tempRoot)

      expect(dirA).not.toBe(dirB)
      expect(resolve(dirA).startsWith(resolve(tempRoot))).toBe(true)
      expect(resolve(dirA).startsWith(resolve(homeDir))).toBe(false)
      expect(resolve(traversalDir).startsWith(resolve(tempRoot))).toBe(true)
      expect(traversalDir).not.toContain('..')

      const env = await resolveBotSessionEnv(
        { id: 'bot-a', projectId: undefined },
        undefined,
        'codex',
        undefined,
        process.platform,
        { tempRoot }
      )
      expect(env[BOT_TEMP_DIR_ENV]).toBe(dirA)
      const stat = await lstat(dirA)
      expect(stat.isDirectory()).toBe(true)

      await removeBotTempFolder('bot-a', tempRoot)
      await expect(lstat(dirA)).rejects.toThrow()
    })
  })

  describe('home keep-list and owner pinning classification', () => {
    it('keeps Orca core/managed home entries and flags stray files as other', () => {
      for (const keep of ['SOUL.md', 'MEMORY.md', 'memory', 'AGENTS.md', 'CLAUDE.md', 'bot.json']) {
        expect(isBotHomeKeepEntry(keep)).toBe(true)
        expect(classifyBotHomeEntry(keep, [])).toBe('home')
      }
      expect(classifyBotHomeEntry('scratch-note.txt', [])).toBe('other')
      expect(classifyBotHomeEntry('debug.log', [])).toBe('other')
      expect(classifyBotHomeEntry('important.csv', ['important.csv'])).toBe('pinned')
      expect(classifyBotHomeEntry('IMPORTANT.CSV', ['important.csv'], 'win32')).toBe('pinned')
    })

    it('rejects traversal and path-separator names in pinnedHomeFiles', () => {
      expect(isSafePinnedHomeEntryName('notes.md')).toBe(true)
      expect(isSafePinnedHomeEntryName('../secret')).toBe(false)
      expect(isSafePinnedHomeEntryName('sub/file.txt')).toBe(false)
      expect(isSafePinnedHomeEntryName('sub\\file.txt')).toBe(false)
      expect(isSafePinnedHomeEntryName('..')).toBe(false)
      expect(isSafePinnedHomeEntryName('.')).toBe(false)
      expect(isSafePinnedHomeEntryName('')).toBe(false)

      const invalid = BotUpdate.safeParse({
        botId: 'bot-1',
        updates: { pinnedHomeFiles: ['../secret'] }
      })
      expect(invalid.success).toBe(false)

      const next = togglePinnedHomeFile(['a.txt'], 'b.txt', true)
      expect(next).toEqual(['a.txt', 'b.txt'])
      expect(togglePinnedHomeFile(next, 'a.txt', false)).toEqual(['b.txt'])
    })
  })

  describe('bot config & RPC round-trip', () => {
    it('validates tempRetentionDays and pinnedHomeFiles and preserves sibling fields on partial updates', () => {
      const bot = makeTestBot({ name: 'Architect', paused: false })
      const parsedUpdate = BotUpdate.parse({
        botId: bot.id,
        updates: { tempRetentionDays: 7, pinnedHomeFiles: ['runbook.md'] }
      })
      const withConfig = applyBotUpdates(bot, parsedUpdate.updates)
      expect(withConfig.tempRetentionDays).toBe(7)
      expect(withConfig.pinnedHomeFiles).toEqual(['runbook.md'])
      expect(withConfig.name).toBe('Architect')
      expect(BotSchema.parse(withConfig).tempRetentionDays).toBe(7)

      const partial = applyBotUpdates(withConfig, { paused: true })
      expect(partial.tempRetentionDays).toBe(7)
      expect(partial.pinnedHomeFiles).toEqual(['runbook.md'])
      expect(partial.paused).toBe(true)

      const cleared = applyBotUpdates(partial, { tempRetentionDays: null, pinnedHomeFiles: [] })
      expect(cleared.tempRetentionDays).toBeUndefined()
      expect(cleared.pinnedHomeFiles).toBeUndefined()

      expect(
        BotUpdate.safeParse({ botId: bot.id, updates: { tempRetentionDays: 0 } }).success
      ).toBe(false)
      expect(
        BotUpdate.safeParse({ botId: bot.id, updates: { tempRetentionDays: 366 } }).success
      ).toBe(false)
    })
  })

  describe('safety limits and dry-run vs execute guarantees', () => {
    it('reports accurate dryRun plan without creating, moving, or deleting any file', async () => {
      await writeFile(join(homeDir, 'SOUL.md'), '# Soul\n')
      await writeFile(join(homeDir, 'MEMORY.md'), '# Memory\n')
      await mkdir(join(homeDir, 'memory'))
      await writeFile(join(homeDir, 'AGENTS.md'), '# Agents\n')
      await writeFile(join(homeDir, 'CLAUDE.md'), '@AGENTS.md\n')
      await writeFile(join(homeDir, 'bot.json'), '{"id":"bot-coord"}\n')
      await writeFile(join(homeDir, 'pinned.txt'), 'keep me\n')
      await writeFile(join(homeDir, 'stray.log'), 'temporary log\n')

      const plan = await runBotTempCleanup({
        botId: 'bot-coord',
        homeDir,
        tempDir,
        retentionDays: 7,
        pinnedHomeFiles: ['pinned.txt'],
        dryRun: true,
        moveHomeClutter: true,
        cleanExpiredTemp: true,
        now: () => NOW
      })

      expect(plan.dryRun).toBe(true)
      expect(plan.toMoveToTemp.map((item) => item.name)).toEqual(['stray.log'])
      expect(plan.movedToTemp).toEqual([])
      expect(plan.deletedFromTemp).toEqual([])
      expect(plan.skipped).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'SOUL.md', reason: 'home_keep' }),
          expect.objectContaining({ name: 'pinned.txt', reason: 'pinned' })
        ])
      )
      // Dry run must NEVER create tempDir or move stray.log.
      await expect(lstat(tempDir)).rejects.toThrow()
      expect(await readFile(join(homeDir, 'stray.log'), 'utf8')).toBe('temporary log\n')
    })

    it('never moves or deletes a full Git repo, linked Git worktree, or nested Git directory', async () => {
      const fullRepo = join(homeDir, 'repo-dir')
      await mkdir(join(fullRepo, '.git'), { recursive: true })
      await writeFile(join(fullRepo, 'README.md'), 'repo')

      const linkedWorktree = join(homeDir, 'linked-wt')
      await mkdir(linkedWorktree, { recursive: true })
      await writeFile(join(linkedWorktree, '.git'), 'gitdir: /somewhere/else/.git/worktrees/wt\n')

      const nestedParent = join(homeDir, 'workspace-parent')
      await mkdir(join(nestedParent, 'sub', 'inner-wt'), { recursive: true })
      await writeFile(join(nestedParent, 'sub', 'inner-wt', '.git'), 'gitdir: /x\n')

      await ensureBotTempFolder('bot-coord', tempRoot)
      const tempGitDir = join(tempDir, 'old-repo')
      await mkdir(join(tempGitDir, '.git'), { recursive: true })
      const oldTime = new Date(NOW - 30 * DAY_MS)
      await utimes(join(tempGitDir, '.git'), oldTime, oldTime)
      await utimes(tempGitDir, oldTime, oldTime)

      const result = await runBotTempCleanup({
        botId: 'bot-coord',
        homeDir,
        tempDir,
        retentionDays: 7,
        dryRun: false,
        moveHomeClutter: true,
        cleanExpiredTemp: true,
        now: () => NOW
      })

      expect(result.movedToTemp).toEqual([])
      expect(result.deletedFromTemp).toEqual([])
      expect(result.skipped).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'repo-dir', location: 'home', reason: 'git_worktree' }),
          expect.objectContaining({ name: 'linked-wt', location: 'home', reason: 'git_worktree' }),
          expect.objectContaining({
            name: 'workspace-parent',
            location: 'home',
            reason: 'git_worktree'
          }),
          expect.objectContaining({ name: 'old-repo', location: 'temp', reason: 'git_worktree' })
        ])
      )
      expect((await lstat(fullRepo)).isDirectory()).toBe(true)
      expect((await lstat(linkedWorktree)).isDirectory()).toBe(true)
      expect((await lstat(nestedParent)).isDirectory()).toBe(true)
      expect((await lstat(tempGitDir)).isDirectory()).toBe(true)
    })

    it('never follows or deletes symlinks pointing outside bot home or bot temp', async () => {
      const outside = join(root, 'outside-secret.txt')
      await writeFile(outside, 'do not touch')
      const outsideDir = join(root, 'outside-dir')
      await mkdir(outsideDir, { recursive: true })
      await writeFile(join(outsideDir, 'keep.txt'), 'secret')

      await symlink(outside, join(homeDir, 'escape-file.link'))
      await ensureBotTempFolder('bot-coord', tempRoot)
      await symlink(outsideDir, join(tempDir, 'escape-dir.link'))

      const result = await runBotTempCleanup({
        botId: 'bot-coord',
        homeDir,
        tempDir,
        retentionDays: 1,
        dryRun: false,
        moveHomeClutter: true,
        cleanExpiredTemp: true,
        now: () => NOW + 30 * DAY_MS
      })

      expect(result.movedToTemp).toEqual([])
      expect(result.deletedFromTemp).toEqual([])
      expect(result.skipped).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'escape-file.link',
            location: 'home',
            reason: 'symlink'
          }),
          expect.objectContaining({ name: 'escape-dir.link', location: 'temp', reason: 'symlink' })
        ])
      )
      expect(await readFile(outside, 'utf8')).toBe('do not touch')
      expect(await readFile(join(outsideDir, 'keep.txt'), 'utf8')).toBe('secret')
    })

    it('keeps a temp directory whose parent mtime is old if it contains a recently modified file', async () => {
      await ensureBotTempFolder('bot-coord', tempRoot)
      const mixedDir = join(tempDir, 'mixed-dir')
      await mkdir(mixedDir, { recursive: true })
      const freshFile = join(mixedDir, 'fresh.txt')
      await writeFile(freshFile, 'still active')

      const oldTime = new Date(NOW - 20 * DAY_MS)
      const freshTime = new Date(NOW - 1 * DAY_MS)
      await utimes(freshFile, freshTime, freshTime)
      await utimes(mixedDir, oldTime, oldTime)

      const expiredDir = join(tempDir, 'stale-dir')
      await mkdir(expiredDir, { recursive: true })
      const staleFile = join(expiredDir, 'stale.txt')
      await writeFile(staleFile, 'old')
      await utimes(staleFile, oldTime, oldTime)
      await utimes(expiredDir, oldTime, oldTime)

      const result = await runBotTempCleanup({
        botId: 'bot-coord',
        homeDir,
        tempDir,
        retentionDays: 7,
        dryRun: false,
        moveHomeClutter: false,
        cleanExpiredTemp: true,
        now: () => NOW
      })

      expect(result.deletedFromTemp.map((item) => item.name)).toEqual(['stale-dir'])
      expect(result.skipped).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: 'mixed-dir',
            location: 'temp',
            reason: 'within_retention'
          })
        ])
      )
      expect(await readFile(freshFile, 'utf8')).toBe('still active')
      await expect(lstat(expiredDir)).rejects.toThrow()
    })

    it('skips locked/in-use entries (EBUSY/EPERM) without aborting remaining items', async () => {
      await writeFile(join(homeDir, 'a-locked.txt'), 'busy')
      await writeFile(join(homeDir, 'b-free.txt'), 'free')
      await ensureBotTempFolder('bot-coord', tempRoot)
      const lockedTemp = join(tempDir, 'c-locked.tmp')
      const freeTemp = join(tempDir, 'd-free.tmp')
      await writeFile(lockedTemp, 'busy temp')
      await writeFile(freeTemp, 'old temp')
      const oldTime = new Date(NOW - 10 * DAY_MS)
      await utimes(lockedTemp, oldTime, oldTime)
      await utimes(freeTemp, oldTime, oldTime)

      const result = await runBotTempCleanup({
        botId: 'bot-coord',
        homeDir,
        tempDir,
        retentionDays: 7,
        dryRun: false,
        moveHomeClutter: true,
        cleanExpiredTemp: true,
        now: () => NOW,
        fsOps: {
          rename: async (src, dest) => {
            if (src.endsWith('a-locked.txt')) {
              throw makeErrno('EBUSY', 'resource busy')
            }
            const { rename } = await import('node:fs/promises')
            await rename(src, dest)
          },
          rm: async (target, options) => {
            if (String(target).endsWith('c-locked.tmp')) {
              throw makeErrno('EPERM', 'operation not permitted')
            }
            const { rm: realRm } = await import('node:fs/promises')
            await realRm(target, options)
          }
        }
      })

      expect(result.movedToTemp.map((item) => item.name)).toEqual(['b-free.txt'])
      expect(result.deletedFromTemp.map((item) => item.name)).toEqual(['d-free.tmp'])
      expect(result.skipped).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'a-locked.txt', location: 'home', reason: 'in_use' }),
          expect.objectContaining({ name: 'c-locked.tmp', location: 'temp', reason: 'in_use' })
        ])
      )
      expect(await readFile(join(homeDir, 'a-locked.txt'), 'utf8')).toBe('busy')
      expect(await readFile(lockedTemp, 'utf8')).toBe('busy temp')
    })

    it('moves clutter without clobbering collisions and handles EXDEV safely', async () => {
      await ensureBotTempFolder('bot-coord', tempRoot)
      await writeFile(join(tempDir, 'report.txt'), 'existing temp report')
      await writeFile(join(homeDir, 'report.txt'), 'new home report')

      const result = await runBotTempCleanup({
        botId: 'bot-coord',
        homeDir,
        tempDir,
        retentionDays: 7,
        dryRun: false,
        moveHomeClutter: true,
        cleanExpiredTemp: false,
        now: () => NOW,
        fsOps: {
          rename: async (src, dest) => {
            if (src.startsWith(homeDir) && dest.startsWith(tempDir)) {
              throw makeErrno('EXDEV', 'cross-device link not permitted')
            }
            const { rename } = await import('node:fs/promises')
            await rename(src, dest)
          }
        }
      })

      expect(result.movedToTemp).toHaveLength(1)
      expect(result.movedToTemp[0]?.destinationPath).toBe(join(tempDir, 'report-2.txt'))
      expect(await readFile(join(tempDir, 'report.txt'), 'utf8')).toBe('existing temp report')
      expect(await readFile(join(tempDir, 'report-2.txt'), 'utf8')).toBe('new home report')
      await expect(lstat(join(homeDir, 'report.txt'))).rejects.toThrow()
    })

    it('periodic scheduler cleans only expired temp entries and never auto-moves home files', async () => {
      const botWithRetention = makeTestBot({
        id: 'bot-auto',
        folder: 'coordinator',
        tempRetentionDays: 7
      })
      const botTemp = await ensureBotTempFolder(botWithRetention.id, tempRoot)
      await writeFile(join(homeDir, 'home-stray.txt'), 'stay put')
      const expired = join(botTemp, 'expired.log')
      const recent = join(botTemp, 'recent.log')
      await writeFile(expired, 'old')
      await writeFile(recent, 'new')
      const oldTime = new Date(NOW - 10 * DAY_MS)
      await utimes(expired, oldTime, oldTime)
      await utimes(recent, new Date(NOW - 1 * DAY_MS), new Date(NOW - 1 * DAY_MS))

      const scheduler = new BotTempCleanupScheduler({
        listBots: () => [botWithRetention],
        botsEnabled: () => true,
        homeDirOf: () => homeDir,
        tempDirOf: (botId) => botTempFolderFor(botId, tempRoot),
        now: () => NOW
      })

      const summary = await scheduler.sweepOnce()
      expect(summary.botsSwept).toBe(1)
      expect(summary.deletedEntries).toBe(1)
      expect(await readFile(join(homeDir, 'home-stray.txt'), 'utf8')).toBe('stay put')
      expect((await readdir(botTemp)).sort()).toEqual(['recent.log'])
    })

    it('dispatches bots.files.tempInfo and bots.files.cleanup over RPC safely', async () => {
      const bot = makeTestBot({
        id: 'bot-rpc',
        folder: 'coordinator',
        tempRetentionDays: 7,
        pinnedHomeFiles: ['keep.md']
      })
      await writeFile(join(homeDir, 'SOUL.md'), '# Soul\n')
      await writeFile(join(homeDir, 'keep.md'), 'pinned\n')
      await writeFile(join(homeDir, 'clutter.txt'), 'temp\n')

      const runtime = new OrcaRuntimeService(null)
      vi.spyOn(runtime.parts.bots.records, 'list').mockReturnValue([bot])
      vi.spyOn(botHomeModule, 'botHomeFolder').mockReturnValue(homeDir)
      vi.spyOn(botTempFolderModule, 'botTempFolderFor').mockReturnValue(tempDir)
      const dispatcher = new RpcDispatcher({ runtime, methods: BOT_TEMP_FILES_METHODS })

      const infoResponse = await dispatcher.dispatch(
        { id: 'r1', authToken: 't', method: 'bots.files.tempInfo', params: { botId: bot.id } },
        { caller: DESKTOP_RPC_CALLER }
      )
      expect(infoResponse.ok).toBe(true)
      if (infoResponse.ok) {
        expect(infoResponse.result).toEqual({
          botId: bot.id,
          homeDir,
          tempDir,
          retentionDays: 7,
          pinnedHomeFiles: ['keep.md']
        })
      }
      // Reading info must never create tempDir.
      await expect(lstat(tempDir)).rejects.toThrow()

      const dryResponse = await dispatcher.dispatch(
        {
          id: 'r2',
          authToken: 't',
          method: 'bots.files.cleanup',
          params: { botId: bot.id, dryRun: true, moveHomeClutter: true }
        },
        { caller: DESKTOP_RPC_CALLER }
      )
      expect(dryResponse.ok).toBe(true)
      if (dryResponse.ok) {
        expect(dryResponse.result).toMatchObject({
          dryRun: true,
          movedToTemp: [],
          toMoveToTemp: [expect.objectContaining({ name: 'clutter.txt' })]
        })
      }
      await expect(lstat(tempDir)).rejects.toThrow()

      const execResponse = await dispatcher.dispatch(
        {
          id: 'r3',
          authToken: 't',
          method: 'bots.files.cleanup',
          params: { botId: bot.id, dryRun: false, moveHomeClutter: true, cleanExpiredTemp: false }
        },
        { caller: DESKTOP_RPC_CALLER }
      )
      expect(execResponse.ok).toBe(true)
      expect(await readFile(join(tempDir, 'clutter.txt'), 'utf8')).toBe('temp\n')
      expect(await readFile(join(homeDir, 'keep.md'), 'utf8')).toBe('pinned\n')
    })
  })
})
