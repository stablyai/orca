// Perf contracts for PR #56296 and PR #68383 (issue #68362):
// - P0: settled unchanged launches and Settings/Share reads hit the stat fingerprint fast path
//   with zero full SHA-256 tree walks, and copy staging streams its digest without re-hashing.
// - P1: manifest persistence is batched to O(1) durable writes per launch regardless of skill count K,
//   and settled unchanged mid-chat syncs perform zero SKILL.md reads, zero manifest re-reads, and
//   zero per-skill parent-directory re-verifications.
import type * as FsPromisesModule from 'node:fs/promises'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as DurableFileWriteModule from '../filesystem/durable-file-write'
import type * as BotSkillProjectsModule from './bot-skill-projects'
import type * as SkillCopyStagingGuardModule from './bot-skill-copy-staging-guard'
import type * as SkillCopyTreeModule from './bot-skill-copy-tree'

const counts = vi.hoisted(() => ({
  durableWrites: 0,
  fullDigests: 0,
  fingerprints: 0,
  admittedReads: 0,
  manifestReads: 0,
  parentDirVerifications: 0
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromisesModule>()
  return {
    ...actual,
    readFile: vi.fn((...args: Parameters<typeof actual.readFile>) => {
      if (String(args[0]).endsWith('bot-skill-copies.json')) {
        counts.manifestReads += 1
      }
      return actual.readFile(...args)
    })
  }
})
vi.mock('./bot-skill-copy-staging-guard', async (importOriginal) => {
  const actual = await importOriginal<typeof SkillCopyStagingGuardModule>()
  return {
    ...actual,
    verifyRealAgentSkillsDir: vi.fn(
      (...args: Parameters<typeof actual.verifyRealAgentSkillsDir>) => {
        counts.parentDirVerifications += 1
        return actual.verifyRealAgentSkillsDir(...args)
      }
    )
  }
})
vi.mock('./bot-skill-projects', async (importOriginal) => {
  const actual = await importOriginal<typeof BotSkillProjectsModule>()
  return {
    ...actual,
    admittedSkill: vi.fn((...args: Parameters<typeof actual.admittedSkill>) => {
      counts.admittedReads += 1
      return actual.admittedSkill(...args)
    })
  }
})

vi.mock('../filesystem/durable-file-write', async (importOriginal) => {
  const actual = await importOriginal<typeof DurableFileWriteModule>()
  return {
    ...actual,
    writeFileDurable: vi.fn((...args: Parameters<typeof actual.writeFileDurable>) => {
      counts.durableWrites += 1
      return actual.writeFileDurable(...args)
    })
  }
})

vi.mock('./bot-skill-copy-tree', async (importOriginal) => {
  const actual = await importOriginal<typeof SkillCopyTreeModule>()
  return {
    ...actual,
    digestSkillTree: vi.fn((...args: Parameters<typeof actual.digestSkillTree>) => {
      counts.fullDigests += 1
      return actual.digestSkillTree(...args)
    }),
    fingerprintSkillTree: vi.fn((...args: Parameters<typeof actual.fingerprintSkillTree>) => {
      counts.fingerprints += 1
      return actual.fingerprintSkillTree(...args)
    })
  }
})

import { botOwnSkillsView, linkBotOwnSkills } from './bot-own-skills'
import { useBotToolCredentialsRoot } from './bot-tool-credentials'
import { makeTestBot } from './bot.test-fixture'
import { readBotShareable } from './sharing/bot-share-sources'

const skillDoc = (name: string, body = 'Steps.'): string =>
  `---\nname: ${name}\ndescription: Skill ${name}\n---\n${body}\n`

async function writeText(root: string, rel: string, text: string): Promise<void> {
  const full = join(root, ...rel.split('/'))
  await mkdir(join(full, '..'), { recursive: true })
  await writeFile(full, text, 'utf8')
}

describe('bot own skills managed copy performance contracts (PR #56296)', () => {
  let root: string
  let home: string

  beforeEach(async () => {
    counts.durableWrites = 0
    counts.fullDigests = 0
    counts.fingerprints = 0
    counts.admittedReads = 0
    counts.manifestReads = 0
    counts.parentDirVerifications = 0
    root = await mkdtemp(join(tmpdir(), 'orca-bot-own-skills-perf-'))
    home = join(root, 'bot-home')
    useBotToolCredentialsRoot(join(root, 'credentials'))
    await writeText(home, 'SOUL.md', '# Bot\n')
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    useBotToolCredentialsRoot(null)
    await rm(root, { recursive: true, force: true })
  })

  it('batches manifest durable writes to O(1) across K skills and skips full SHA-256 on unchanged reads', async () => {
    const skillCount = 8
    for (let i = 0; i < skillCount; i++) {
      await writeText(home, `skills/skill-${i}/SKILL.md`, skillDoc(`skill-${i}`, 'v1'))
      await writeText(home, `skills/skill-${i}/notes.txt`, `body-${i}-v1`)
    }

    // Advance clock past the racy-stat window relative to on-disk file mtimes without sleeping.
    const settledNow = Date.now() + 10_000
    vi.spyOn(Date, 'now').mockReturnValue(settledNow)

    // Initial materialization of K skills: 1 batched manifest write and 0 post-copy full digests.
    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })
    expect(counts.durableWrites).toBe(1)
    expect(counts.fullDigests).toBe(0)

    // Unchanged launch, Settings view, and Share read hit stat fast paths (0 digests, 0 writes,
    // 0 own SKILL.md reads/parses, 0 manifest re-reads after warmup, 0 per-skill parent checks).
    Object.assign(counts, {
      durableWrites: 0,
      fullDigests: 0,
      admittedReads: 0,
      manifestReads: 0,
      parentDirVerifications: 0
    })
    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })
    expect(counts).toMatchObject({
      durableWrites: 0,
      fullDigests: 0,
      admittedReads: 0,
      manifestReads: 1,
      parentDirVerifications: 0
    })
    counts.manifestReads = 0
    await linkBotOwnSkills(home, {
      agent: 'antigravity',
      platform: 'win32',
      agentsFolderOnly: true,
      createMissingSkillsDir: false
    })
    expect(counts).toMatchObject({
      durableWrites: 0,
      fullDigests: 0,
      admittedReads: 0,
      manifestReads: 0,
      parentDirVerifications: 0
    })

    const view = await botOwnSkillsView(home, 'win32')
    expect(view.skills).toHaveLength(skillCount)
    expect(view.agentOnly).toEqual([])
    expect(counts.fullDigests).toBe(0)

    const bot = makeTestBot({ id: 'bot-agy', name: 'Agy Bot', agent: 'antigravity' })
    const shareable = await readBotShareable({ bot, home, automations: [] })
    expect(shareable.skills).toHaveLength(skillCount)
    expect(counts.fullDigests).toBe(0)

    // Editing one skill re-reads only that skill's SKILL.md (not all K skills).
    await writeText(home, 'skills/skill-0/SKILL.md', skillDoc('skill-0', 'single-edit'))
    counts.admittedReads = 0
    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })
    expect(counts.admittedReads).toBe(1)
    expect(await readFile(join(home, '.agents/skills/skill-0/SKILL.md'), 'utf8')).toContain(
      'single-edit'
    )

    // Refreshing all K changed skills performs O(1) manifest writes (1 write-ahead + 1 final),
    // skips full hashing on settled dest (fast path), and runs source digest + post-displacement
    // + pre-delete backup verification (3 * K) without double-walking cold misses.
    for (let i = 0; i < skillCount; i++) {
      await writeText(home, `skills/skill-${i}/SKILL.md`, skillDoc(`skill-${i}`, 'updated-v2'))
    }
    counts.durableWrites = 0
    counts.fullDigests = 0
    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })
    expect(counts.durableWrites).toBe(2)
    expect(counts.fullDigests).toBe(3 * skillCount)
    expect(await readFile(join(home, '.agents/skills/skill-0/SKILL.md'), 'utf8')).toContain(
      'updated-v2'
    )
    expect(await readFile(join(home, '.agents/skills/skill-7/SKILL.md'), 'utf8')).toContain(
      'updated-v2'
    )
  })

  it('skips metadata pre-walk on cold misses (single digest walk, no double lstat)', async () => {
    await writeText(home, 'skills/cold/SKILL.md', skillDoc('cold', 'v1'))
    // Keep clock inside the racy window so the initial stat is unsettled (cold miss on next read).
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now)

    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })
    counts.fingerprints = 0
    counts.fullDigests = 0

    // Cold Settings read must go straight to digestSkillTree without a wasted fingerprint walk.
    const view = await botOwnSkillsView(home, 'win32')
    expect(view.skills).toHaveLength(1)
    expect(counts.fingerprints).toBe(0)
    expect(counts.fullDigests).toBe(1)
  })
})
