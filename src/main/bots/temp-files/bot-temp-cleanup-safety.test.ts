import { runProcess } from '@orca/process-host'
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rm,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { botTempFolderFor, ensureBotTempFolder } from './bot-temp-folder'
import { runBotTempCleanup } from './bot-temp-cleanup-service'
import { BotTempCleanupScheduler } from './bot-temp-cleanup-scheduler'

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = Date.UTC(2026, 11, 30, 12, 0, 0)

async function initBareGitRepo(repoPath: string): Promise<void> {
  const result = await runProcess({ program: 'git', args: ['init', '--bare', repoPath] })
  if (result.code !== 0) {
    throw new Error(`git init --bare failed: ${result.stderr}`)
  }
}

function makeErrno(code: string, message: string): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException = new Error(message)
  error.code = code
  return error
}

async function ageTree(rootPath: string, timestamp: Date): Promise<void> {
  const entries = await readdir(rootPath)
  for (const name of entries) {
    const child = join(rootPath, name)
    const st = await lstat(child)
    if (st.isDirectory()) {
      await ageTree(child, timestamp)
    } else if (!st.isSymbolicLink()) {
      await utimes(child, timestamp, timestamp)
    }
  }
  await utimes(rootPath, timestamp, timestamp)
}

describe('bot temp clean-up data-integrity safety guarantees', () => {
  let root: string
  let homeDir: string
  let tempRoot: string
  let tempDir: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-bot-temp-safety-'))
    homeDir = join(root, 'bots', 'worker-bot')
    tempRoot = join(root, 'app-data', 'bot-temp')
    tempDir = botTempFolderFor('bot-safety', tempRoot)
    await mkdir(homeDir, { recursive: true })
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('detects top-level and nested bare Git repositories and skips both move and delete', async () => {
    const topBareHome = join(homeDir, 'mirror.git')
    const nestedBareHome = join(homeDir, 'backups', 'nested-mirror.git')
    await mkdir(topBareHome, { recursive: true })
    await mkdir(nestedBareHome, { recursive: true })
    await initBareGitRepo(topBareHome)
    await initBareGitRepo(nestedBareHome)

    await ensureBotTempFolder('bot-safety', tempRoot)
    const topBareTemp = join(tempDir, 'old-mirror.git')
    const nestedBareTemp = join(tempDir, 'archive', 'inner.git')
    await mkdir(topBareTemp, { recursive: true })
    await mkdir(nestedBareTemp, { recursive: true })
    await initBareGitRepo(topBareTemp)
    await initBareGitRepo(nestedBareTemp)

    const oldTime = new Date(NOW - 30 * DAY_MS)
    await ageTree(topBareTemp, oldTime)
    await ageTree(join(tempDir, 'archive'), oldTime)

    const result = await runBotTempCleanup({
      botId: 'bot-safety',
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
        expect.objectContaining({ name: 'mirror.git', location: 'home', reason: 'git_worktree' }),
        expect.objectContaining({ name: 'backups', location: 'home', reason: 'git_worktree' }),
        expect.objectContaining({
          name: 'old-mirror.git',
          location: 'temp',
          reason: 'git_worktree'
        }),
        expect.objectContaining({ name: 'archive', location: 'temp', reason: 'git_worktree' })
      ])
    )
    expect((await lstat(join(topBareHome, 'HEAD'))).isFile()).toBe(true)
    expect((await lstat(join(nestedBareHome, 'HEAD'))).isFile()).toBe(true)
    expect((await lstat(join(topBareTemp, 'HEAD'))).isFile()).toBe(true)
    expect((await lstat(join(nestedBareTemp, 'HEAD'))).isFile()).toBe(true)
  })

  it('preserves the verified destination when EXDEV source removal partially deletes before failing', async () => {
    const srcDir = join(homeDir, 'bundle')
    await mkdir(join(srcDir, 'locked'), { recursive: true })
    await writeFile(join(srcDir, 'a.txt'), 'must never vanish')
    await writeFile(join(srcDir, 'locked', 'b.txt'), 'locked payload')

    const result = await runBotTempCleanup({
      botId: 'bot-safety',
      homeDir,
      tempDir,
      retentionDays: 7,
      dryRun: false,
      moveHomeClutter: true,
      cleanExpiredTemp: false,
      now: () => NOW,
      fsOps: {
        rename: async (src, dest) => {
          if (src === srcDir) {
            throw makeErrno('EXDEV', 'cross-device link not permitted')
          }
          const { rename: realRename } = await import('node:fs/promises')
          await realRename(src, dest)
        },
        rm: async (target, options) => {
          if (String(target) === srcDir) {
            // Simulate recursive rm deleting a.txt before hitting a permission-restricted child.
            await rm(join(srcDir, 'a.txt'), { force: true })
            throw makeErrno('EACCES', 'permission denied on locked child')
          }
          await rm(target, options)
        }
      }
    })

    const destDir = join(tempDir, 'bundle')
    expect(await readFile(join(destDir, 'a.txt'), 'utf8')).toBe('must never vanish')
    expect(await readFile(join(destDir, 'locked', 'b.txt'), 'utf8')).toBe('locked payload')
    expect(result.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'bundle', location: 'home', reason: 'in_use' })
      ])
    )
  })

  it('re-reads live bot retention settings before starting each bot in a scheduled sweep', async () => {
    const botA = makeTestBot({ id: 'bot-a', folder: 'bot-a', tempRetentionDays: 7 })
    const botBDisabled = makeTestBot({ id: 'bot-b', folder: 'bot-b', tempRetentionDays: 7 })
    const botBExtended = makeTestBot({ id: 'bot-c', folder: 'bot-c', tempRetentionDays: 7 })

    const homeA = join(root, 'bots', 'bot-a')
    const homeB = join(root, 'bots', 'bot-b')
    const homeC = join(root, 'bots', 'bot-c')
    await mkdir(homeA, { recursive: true })
    await mkdir(homeB, { recursive: true })
    await mkdir(homeC, { recursive: true })

    const tempA = await ensureBotTempFolder(botA.id, tempRoot)
    const tempB = await ensureBotTempFolder(botBDisabled.id, tempRoot)
    const tempC = await ensureBotTempFolder(botBExtended.id, tempRoot)

    const tenDaysAgo = new Date(NOW - 10 * DAY_MS)
    for (const dir of [tempA, tempB, tempC]) {
      const file = join(dir, 'aged.log')
      await writeFile(file, 'ten days old')
      await utimes(file, tenDaysAgo, tenDaysAgo)
    }

    let liveBots = [botA, botBDisabled, botBExtended]
    const scheduler = new BotTempCleanupScheduler({
      listBots: () => liveBots,
      botsEnabled: () => true,
      homeDirOf: (bot) => {
        if (bot.id === botA.id) {
          // Owner disables bot-b and raises bot-c retention to 30 days while bot-a is running.
          liveBots = [
            botA,
            { ...botBDisabled, tempRetentionDays: undefined },
            { ...botBExtended, tempRetentionDays: 30 }
          ]
        }
        return join(root, 'bots', bot.folder)
      },
      tempDirOf: (botId) => botTempFolderFor(botId, tempRoot),
      now: () => NOW
    })

    const summary = await scheduler.sweepOnce()
    expect(summary.botsSwept).toBe(2)
    expect(summary.deletedEntries).toBe(1)
    await expect(lstat(join(tempA, 'aged.log'))).rejects.toThrow()
    expect(await readFile(join(tempB, 'aged.log'), 'utf8')).toBe('ten days old')
    expect(await readFile(join(tempC, 'aged.log'), 'utf8')).toBe('ten days old')
  })

  it('re-inspects directory trees before execute to catch fresh descendants and new nested .git markers', async () => {
    const projectDir = join(homeDir, 'project-dir')
    await mkdir(join(projectDir, 'nested'), { recursive: true })
    await writeFile(join(projectDir, 'nested', 'notes.txt'), 'draft')

    await ensureBotTempFolder('bot-safety', tempRoot)
    const jobDir = join(tempDir, 'job')
    await mkdir(jobDir, { recursive: true })
    const jobOut = join(jobDir, 'out.log')
    await writeFile(jobOut, 'old output')
    const oldTime = new Date(NOW - 20 * DAY_MS)
    await utimes(jobOut, oldTime, oldTime)
    await utimes(jobDir, oldTime, oldTime)

    let projectLstatCalls = 0
    let jobLstatCalls = 0

    const result = await runBotTempCleanup({
      botId: 'bot-safety',
      homeDir,
      tempDir,
      retentionDays: 7,
      dryRun: false,
      moveHomeClutter: true,
      cleanExpiredTemp: true,
      now: () => NOW,
      fsOps: {
        lstat: async (target) => {
          if (target === projectDir) {
            projectLstatCalls += 1
            if (projectLstatCalls === 2) {
              // A nested .git worktree marker appears between plan and move.
              await writeFile(join(projectDir, 'nested', '.git'), 'gitdir: /repo/.git/worktrees/x')
            }
          }
          if (target === jobDir) {
            jobLstatCalls += 1
            if (jobLstatCalls === 2) {
              // A process updates an existing descendant file without changing jobDir's mtime.
              await writeFile(jobOut, 'fresh output')
              const freshTime = new Date(NOW - 1000)
              await utimes(jobOut, freshTime, freshTime)
              await utimes(jobDir, oldTime, oldTime)
            }
          }
          return lstat(target)
        }
      }
    })

    expect(result.movedToTemp).toEqual([])
    expect(result.deletedFromTemp).toEqual([])
    expect(result.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'project-dir', location: 'home', reason: 'git_worktree' }),
        expect.objectContaining({ name: 'job', location: 'temp', reason: 'within_retention' })
      ])
    )
    expect((await lstat(projectDir)).isDirectory()).toBe(true)
    expect(await readFile(jobOut, 'utf8')).toBe('fresh output')
  })

  it('skips real open files and directories holding open files on POSIX during both move and delete', async () => {
    const activeHomeFile = join(homeDir, 'active.log')
    const activeHomeDir = join(homeDir, 'active-dir')
    await mkdir(activeHomeDir, { recursive: true })
    const activeNestedHomeFile = join(activeHomeDir, 'stream.log')
    const idleHomeFile = join(homeDir, 'idle.log')
    await writeFile(activeHomeFile, 'open in home')
    await writeFile(activeNestedHomeFile, 'open in subdir')
    await writeFile(idleHomeFile, 'closed in home')

    await ensureBotTempFolder('bot-safety', tempRoot)
    const activeTempFile = join(tempDir, 'active-temp.log')
    const activeTempDir = join(tempDir, 'active-temp-dir')
    await mkdir(activeTempDir, { recursive: true })
    const activeNestedTempFile = join(activeTempDir, 'child.log')
    const idleTempFile = join(tempDir, 'idle-temp.log')
    await writeFile(activeTempFile, 'open in temp')
    await writeFile(activeNestedTempFile, 'open in temp subdir')
    await writeFile(idleTempFile, 'closed in temp')

    const oldTime = new Date(NOW - 20 * DAY_MS)
    await utimes(activeTempFile, oldTime, oldTime)
    await utimes(activeNestedTempFile, oldTime, oldTime)
    await utimes(activeTempDir, oldTime, oldTime)
    await utimes(idleTempFile, oldTime, oldTime)

    const handles = await Promise.all([
      open(activeHomeFile, 'a'),
      open(activeNestedHomeFile, 'a'),
      open(activeTempFile, 'a'),
      open(activeNestedTempFile, 'a')
    ])

    try {
      const result = await runBotTempCleanup({
        botId: 'bot-safety',
        homeDir,
        tempDir,
        retentionDays: 7,
        dryRun: false,
        moveHomeClutter: true,
        cleanExpiredTemp: true,
        now: () => NOW
      })

      expect(result.movedToTemp.map((item) => item.name)).toEqual(['idle.log'])
      expect(result.deletedFromTemp.map((item) => item.name)).toEqual(['idle-temp.log'])
      expect(result.skipped).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: 'active.log', location: 'home', reason: 'in_use' }),
          expect.objectContaining({ name: 'active-dir', location: 'home', reason: 'in_use' }),
          expect.objectContaining({ name: 'active-temp.log', location: 'temp', reason: 'in_use' }),
          expect.objectContaining({ name: 'active-temp-dir', location: 'temp', reason: 'in_use' })
        ])
      )
      expect(await readFile(activeHomeFile, 'utf8')).toBe('open in home')
      expect(await readFile(activeNestedHomeFile, 'utf8')).toBe('open in subdir')
      expect(await readFile(activeTempFile, 'utf8')).toBe('open in temp')
      expect(await readFile(activeNestedTempFile, 'utf8')).toBe('open in temp subdir')
    } finally {
      await Promise.all(handles.map((handle) => handle.close()))
    }
  })

  it('starts the retention clock at move time so old owner-moved clutter keeps the full retention window', async () => {
    const oldFile = join(homeDir, 'old-export.csv')
    const oldDir = join(homeDir, 'old-bundle')
    await mkdir(oldDir, { recursive: true })
    const oldNested = join(oldDir, 'data.json')
    await writeFile(oldFile, 'old csv')
    await writeFile(oldNested, '{"old":true}')

    const thirtyDaysAgo = new Date(NOW - 30 * DAY_MS)
    await utimes(oldFile, thirtyDaysAgo, thirtyDaysAgo)
    await utimes(oldNested, thirtyDaysAgo, thirtyDaysAgo)
    await utimes(oldDir, thirtyDaysAgo, thirtyDaysAgo)

    const moved = await runBotTempCleanup({
      botId: 'bot-safety',
      homeDir,
      tempDir,
      retentionDays: 7,
      dryRun: false,
      moveHomeClutter: true,
      cleanExpiredTemp: false,
      now: () => NOW
    })
    expect(moved.movedToTemp.map((item) => item.name).sort()).toEqual([
      'old-bundle',
      'old-export.csv'
    ])

    // Six hours later, neither moved entry should be deleted yet.
    const sixHoursLater = await runBotTempCleanup({
      botId: 'bot-safety',
      homeDir,
      tempDir,
      retentionDays: 7,
      dryRun: false,
      moveHomeClutter: false,
      cleanExpiredTemp: true,
      now: () => NOW + 6 * 60 * 60 * 1000
    })
    expect(sixHoursLater.deletedFromTemp).toEqual([])
    expect(sixHoursLater.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'old-export.csv',
          location: 'temp',
          reason: 'within_retention'
        }),
        expect.objectContaining({
          name: 'old-bundle',
          location: 'temp',
          reason: 'within_retention'
        })
      ])
    )
    expect(await readFile(join(tempDir, 'old-export.csv'), 'utf8')).toBe('old csv')
    expect(await readFile(join(tempDir, 'old-bundle', 'data.json'), 'utf8')).toBe('{"old":true}')

    // After the full 7-day retention window elapses from move time, both entries expire.
    const eightDaysLater = await runBotTempCleanup({
      botId: 'bot-safety',
      homeDir,
      tempDir,
      retentionDays: 7,
      dryRun: false,
      moveHomeClutter: false,
      cleanExpiredTemp: true,
      now: () => NOW + 8 * DAY_MS
    })
    expect(eightDaysLater.deletedFromTemp.map((item) => item.name).sort()).toEqual([
      'old-bundle',
      'old-export.csv'
    ])
  })

  it('conservatively skips entries as in_use when the open-file probe cannot verify safety', async () => {
    const homeFile = join(homeDir, 'maybe-open.log')
    await writeFile(homeFile, 'keep safe')
    await ensureBotTempFolder('bot-safety', tempRoot)
    const tempFile = join(tempDir, 'old-maybe-open.log')
    await writeFile(tempFile, 'keep temp safe')
    const oldTime = new Date(NOW - 20 * DAY_MS)
    await utimes(tempFile, oldTime, oldTime)

    const unverifiedDryRun = await runBotTempCleanup({
      botId: 'bot-safety',
      homeDir,
      tempDir,
      retentionDays: 7,
      dryRun: true,
      moveHomeClutter: true,
      cleanExpiredTemp: true,
      now: () => NOW,
      openFileProbe: async () => ({ status: 'unverified' })
    })
    expect(unverifiedDryRun.toMoveToTemp).toEqual([])
    expect(unverifiedDryRun.toDeleteFromTemp).toEqual([])
    expect(unverifiedDryRun.skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'maybe-open.log', location: 'home', reason: 'in_use' }),
        expect.objectContaining({ name: 'old-maybe-open.log', location: 'temp', reason: 'in_use' })
      ])
    )

    const unverifiedExec = await runBotTempCleanup({
      botId: 'bot-safety',
      homeDir,
      tempDir,
      retentionDays: 7,
      dryRun: false,
      moveHomeClutter: true,
      cleanExpiredTemp: true,
      now: () => NOW,
      openFileProbe: async () => ({ status: 'unverified' })
    })
    expect(unverifiedExec.movedToTemp).toEqual([])
    expect(unverifiedExec.deletedFromTemp).toEqual([])
    expect(await readFile(homeFile, 'utf8')).toBe('keep safe')
    expect(await readFile(tempFile, 'utf8')).toBe('keep temp safe')

    const verifiedExec = await runBotTempCleanup({
      botId: 'bot-safety',
      homeDir,
      tempDir,
      retentionDays: 7,
      dryRun: false,
      moveHomeClutter: true,
      cleanExpiredTemp: true,
      now: () => NOW,
      openFileProbe: async (dir) => ({
        status: 'ok',
        openPaths: new Set(),
        resolvedRoot: dir
      })
    })
    expect(verifiedExec.movedToTemp.map((item) => item.name)).toEqual(['maybe-open.log'])
    expect(verifiedExec.deletedFromTemp.map((item) => item.name)).toEqual(['old-maybe-open.log'])
  })
})
