import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { botOwnSkillFolders, botOwnSkillsView, linkBotOwnSkills } from './bot-own-skills'
import { linkedSkillProjects } from './bot-skill-projects'
import { MAX_SKILL_COPY_DEPTH, SKILL_COPY_LIMITS } from './bot-skill-copy-tree'
import { makeTestBot } from './bot.test-fixture'
import { useBotToolCredentialsRoot } from './bot-tool-credentials'
import { readBotShareable } from './sharing/bot-share-sources'
import { isNativeChatSkillForAgent } from '../../shared/native-chat/input/commands/native-chat-skill-visibility'
import type { Repo } from '../../shared/repository/repo-types'
import { discoverSkills } from '../skills/discovery/skill-native-discovery'

const skillDoc = (name: string, body = 'Steps.'): string =>
  `---\nname: ${name}\ndescription: Skill ${name}\n---\n${body}\n`

async function writeText(root: string, rel: string, text: string): Promise<void> {
  const full = join(root, ...rel.split('/'))
  await mkdir(join(full, '..'), { recursive: true })
  await writeFile(full, text, 'utf8')
}

describe('bot own skills on Windows Antigravity', () => {
  let root: string
  let home: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-bot-own-skills-test-'))
    home = join(root, 'bot-home')
    useBotToolCredentialsRoot(join(root, 'credentials'))
    await writeText(home, 'SOUL.md', '# Bot\n')
  })

  afterEach(async () => {
    useBotToolCredentialsRoot(null)
    await rm(root, { recursive: true, force: true })
  })

  it('materializes real directory copies in .agents/skills only for Antigravity on win32', async () => {
    await writeText(home, 'skills/triage/SKILL.md', skillDoc('triage'))
    await writeText(home, 'skills/triage/references/guide.md', 'Guide v1\n')

    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })

    const agentsEntry = await lstat(join(home, '.agents/skills/triage'))
    expect(agentsEntry.isDirectory()).toBe(true)
    expect(agentsEntry.isSymbolicLink()).toBe(false)
    expect(await readFile(join(home, '.agents/skills/triage/references/guide.md'), 'utf8')).toBe(
      'Guide v1\n'
    )
    const claudeDir = await lstat(join(home, '.claude/skills'))
    expect(claudeDir.isSymbolicLink()).toBe(true)
    expect(await realpath(join(home, '.claude/skills'))).toBe(await realpath(join(home, 'skills')))
    expect(await readFile(join(home, '.claude/skills/triage/SKILL.md'), 'utf8')).toContain(
      'Skill triage'
    )

    const posixHome = join(root, 'posix-home')
    await writeText(posixHome, 'skills/triage/SKILL.md', skillDoc('triage'))
    await linkBotOwnSkills(posixHome, { agent: 'antigravity', platform: 'darwin' })
    expect((await lstat(join(posixHome, '.agents/skills'))).isSymbolicLink()).toBe(true)
    expect(await realpath(join(posixHome, '.agents/skills'))).toBe(
      await realpath(join(posixHome, 'skills'))
    )

    const winClaudeHome = join(root, 'win-claude-home')
    await writeText(winClaudeHome, 'skills/triage/SKILL.md', skillDoc('triage'))
    await linkBotOwnSkills(winClaudeHome, { agent: 'claude', platform: 'win32' })
    expect((await lstat(join(winClaudeHome, '.agents/skills'))).isSymbolicLink()).toBe(true)
    expect(await realpath(join(winClaudeHome, '.agents/skills'))).toBe(
      await realpath(join(winClaudeHome, 'skills'))
    )
  })

  it('replaces an existing skill link to skills/<name>, never external links or user folders', async () => {
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'
    await writeText(home, 'skills/triage/SKILL.md', skillDoc('triage'))
    await writeText(home, 'skills/user-owned/SKILL.md', skillDoc('user-owned', 'From skills/'))
    await writeText(home, 'skills/external/SKILL.md', skillDoc('external', 'From skills/'))
    await writeText(root, 'outside/external/SKILL.md', skillDoc('external', 'From outside'))

    // Legacy real `.agents/skills` holding a per-skill link, a user folder, and an outside link.
    await mkdir(join(home, '.agents/skills'), { recursive: true })
    await symlink(
      join(await realpath(home), 'skills/triage'),
      join(home, '.agents/skills/triage'),
      linkType
    )
    await writeText(
      home,
      '.agents/skills/user-owned/SKILL.md',
      skillDoc('user-owned', 'Manual local copy')
    )
    await symlink(join(root, 'outside/external'), join(home, '.agents/skills/external'), linkType)
    // Two skills that are links in skills/ too: a per-skill link to the first, the user's own link to
    // the folder behind the second.
    for (const [name, target] of [
      ['shared', join(await realpath(home), 'skills/shared')],
      ['theirs', join(root, 'outside/theirs')]
    ]) {
      await writeText(root, `outside/${name}/SKILL.md`, skillDoc(name))
      await symlink(join(root, 'outside', name), join(home, 'skills', name), linkType)
      await symlink(target, join(home, '.agents/skills', name), linkType)
    }

    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })

    expect((await lstat(join(home, '.agents/skills/triage'))).isSymbolicLink()).toBe(false)
    expect((await lstat(join(home, '.agents/skills/shared'))).isSymbolicLink()).toBe(false)
    expect((await lstat(join(home, '.agents/skills/theirs'))).isSymbolicLink()).toBe(true)
    expect(await readFile(join(home, '.agents/skills/user-owned/SKILL.md'), 'utf8')).toContain(
      'Manual local copy'
    )
    expect((await lstat(join(home, '.agents/skills/external'))).isSymbolicLink()).toBe(true)
    expect(await realpath(join(home, '.agents/skills/external'))).toBe(
      await realpath(join(root, 'outside/external'))
    )

    // Switching from a directory-linked win32 Claude bot to Antigravity materializes real copies.
    const switchedHome = join(root, 'switched-home')
    await writeText(switchedHome, 'skills/triage/SKILL.md', skillDoc('triage'))
    await linkBotOwnSkills(switchedHome, { agent: 'claude', platform: 'win32' })
    expect((await lstat(join(switchedHome, '.agents/skills'))).isSymbolicLink()).toBe(true)

    await linkBotOwnSkills(switchedHome, { agent: 'antigravity', platform: 'win32' })
    expect((await lstat(join(switchedHome, '.agents/skills'))).isSymbolicLink()).toBe(false)
    expect((await lstat(join(switchedHome, '.agents/skills/triage'))).isSymbolicLink()).toBe(false)
    expect((await lstat(join(switchedHome, '.claude/skills'))).isSymbolicLink()).toBe(true)
    expect(await readFile(join(switchedHome, 'skills/triage/SKILL.md'), 'utf8')).toContain(
      'Skill triage'
    )
  })

  it('refreshes pristine copies, prunes deleted skills, and never deletes user-added files', async () => {
    await writeText(home, 'skills/triage/SKILL.md', skillDoc('triage', 'v1'))
    await writeText(home, 'skills/triage/old.txt', 'old')
    await writeText(home, 'skills/notes/SKILL.md', skillDoc('notes', 'v1'))

    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })

    await writeText(home, 'skills/triage/SKILL.md', skillDoc('triage', 'v2'))
    await rm(join(home, 'skills/triage/old.txt'))
    await writeText(home, 'skills/triage/new.txt', 'new')

    // Any user-added file (including dot-underscore names) must preserve the folder on refresh and prune.
    await writeText(home, '.agents/skills/notes/._notes.md', 'keep me')
    await writeText(home, 'skills/notes/SKILL.md', skillDoc('notes', 'v2'))

    await linkBotOwnSkills(home, { agent: 'codex', platform: 'win32' })

    expect(await readFile(join(home, '.agents/skills/triage/SKILL.md'), 'utf8')).toContain('v2')
    expect(await readFile(join(home, '.agents/skills/triage/new.txt'), 'utf8')).toBe('new')
    expect(await lstat(join(home, '.agents/skills/triage/old.txt')).catch(() => null)).toBeNull()
    expect(await readFile(join(home, '.agents/skills/notes/._notes.md'), 'utf8')).toBe('keep me')

    await rm(join(home, 'skills'), { recursive: true, force: true })
    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })

    expect(await lstat(join(home, '.agents/skills/triage')).catch(() => null)).toBeNull()
    expect(await readFile(join(home, '.agents/skills/notes/._notes.md'), 'utf8')).toBe('keep me')
    expect(await lstat(join(home, '.orca/bot-skill-copies.json')).catch(() => null)).toBeNull()
  })

  it('refuses untracked publication when manifest is unavailable, then recovers cleanly', async () => {
    await writeText(home, 'skills/triage/SKILL.md', skillDoc('triage', 'v1'))
    // Block `.orca` with a plain file so the manifest cannot be written.
    await writeText(home, '.orca', 'not-a-dir')

    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })
    expect(await lstat(join(home, '.agents/skills/triage')).catch(() => null)).toBeNull()

    await rm(join(home, '.orca'))
    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })
    expect(await readFile(join(home, '.agents/skills/triage/SKILL.md'), 'utf8')).toContain('v1')

    await writeText(home, 'skills/triage/SKILL.md', skillDoc('triage', 'v2'))
    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })
    expect(await readFile(join(home, '.agents/skills/triage/SKILL.md'), 'utf8')).toContain('v2')
  })

  it.skipIf(process.platform === 'win32')(
    'isolates unreadable assets so Settings, pruning, and sibling skills continue working',
    async () => {
      await writeText(home, 'skills/first/SKILL.md', skillDoc('first'))
      await writeText(home, 'skills/first/guide.txt', 'guide')
      await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })

      const lockedGuide = join(home, '.agents/skills/first/guide.txt')
      await chmod(lockedGuide, 0)
      try {
        const view = await botOwnSkillsView(home, 'win32')
        expect(view.skills.map((skill) => skill.name)).toEqual(['first'])

        await writeText(home, 'skills/second/SKILL.md', skillDoc('second'))
        await rm(join(home, 'skills/first'), { recursive: true, force: true })
        await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })

        expect(await readFile(join(home, '.agents/skills/second/SKILL.md'), 'utf8')).toContain(
          'Skill second'
        )
      } finally {
        await chmod(lockedGuide, 0o600).catch(() => {})
      }

      // Once readable again, the retained tracking record lets the next launch prune `first`.
      await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })
      expect(await lstat(join(home, '.agents/skills/first')).catch(() => null)).toBeNull()

      // An unreadable source SKILL.md must not delete its working managed copy.
      const sourceSkill = join(home, 'skills/second/SKILL.md')
      await chmod(sourceSkill, 0)
      try {
        await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })
        expect(await readFile(join(home, '.agents/skills/second/SKILL.md'), 'utf8')).toContain(
          'Skill second'
        )
      } finally {
        await chmod(sourceSkill, 0o600).catch(() => {})
      }

      // An unreadable manifest must not erase tracking for existing copies when adding a new skill.
      const manifestPath = join(home, '.orca/bot-skill-copies.json')
      await writeText(home, 'skills/third/SKILL.md', skillDoc('third'))
      await chmod(manifestPath, 0)
      try {
        await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })
      } finally {
        await chmod(manifestPath, 0o600).catch(() => {})
      }
      const preserved: unknown = JSON.parse(await readFile(manifestPath, 'utf8'))
      expect(preserved).toMatchObject({
        version: 1,
        entries: { second: { digest: expect.any(String) } }
      })
      expect(preserved).not.toMatchObject({ entries: { third: expect.anything() } })
    }
  )

  it('never copies symlinks inside skills, ignores traversal manifests, and enforces depth parity', async () => {
    await writeText(root, 'secret/token.txt', 'top-secret')
    await writeText(home, 'skills/triage/SKILL.md', skillDoc('triage'))
    await symlink(
      join(root, 'secret'),
      join(home, 'skills/triage/linked-dir'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )

    // Depth exactly at MAX_SKILL_COPY_DEPTH succeeds completely; one level deeper is refused.
    const exactSegments = Array.from({ length: MAX_SKILL_COPY_DEPTH }, (_, i) => `d${i}`).join('/')
    await writeText(home, `skills/triage/${exactSegments}/leaf.txt`, 'at-limit')
    await writeText(home, 'skills/too-deep/SKILL.md', skillDoc('too-deep'))
    await writeText(home, `skills/too-deep/${exactSegments}/extra/leaf.txt`, 'past-limit')

    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })

    expect(await lstat(join(home, '.agents/skills/triage/linked-dir')).catch(() => null)).toBeNull()
    expect(
      await readFile(join(home, `.agents/skills/triage/${exactSegments}/leaf.txt`), 'utf8')
    ).toBe('at-limit')
    expect(await lstat(join(home, '.agents/skills/too-deep')).catch(() => null)).toBeNull()

    // Second launch does not rewrite `triage` (same directory inode).
    const before = await lstat(join(home, '.agents/skills/triage'), { bigint: true })
    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })
    const after = await lstat(join(home, '.agents/skills/triage'), { bigint: true })
    expect(after.ino).toBe(before.ino)

    await writeText(home, 'keep/SKILL.md', skillDoc('keep'))
    const manifestPath = join(home, '.orca/bot-skill-copies.json')
    const raw = await readFile(manifestPath, 'utf8')
    const injected = raw.replace(
      '"entries": {',
      `"entries": {\n    "../../keep": { "digest": "${'0'.repeat(64)}" },`
    )
    await writeFile(manifestPath, injected, 'utf8')

    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })
    expect(await readFile(join(home, 'keep/SKILL.md'), 'utf8')).toContain('Skill keep')
  })

  it('deduplicates managed copies in Settings and Share identically to symlinks', async () => {
    await writeText(home, 'skills/triage/SKILL.md', skillDoc('triage'))
    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })

    const view = await botOwnSkillsView(home, 'win32')
    expect(view.skills).toEqual([
      {
        name: 'triage',
        description: 'Skill triage',
        folder: await realpath(join(home, 'skills/triage')),
        loadedBy: ['claude', 'agents']
      }
    ])
    expect(view.agentOnly).toEqual([])

    const bot = makeTestBot({ id: 'bot-agy', name: 'Agy Bot', agent: 'antigravity' })
    const shareable = await readBotShareable({ bot, home, automations: [] })
    expect(
      shareable.skills.map((skill) => ({ name: skill.name, homePath: skill.homePath }))
    ).toEqual([{ name: 'triage', homePath: 'skills/triage' }])
    expect(shareable.leftOut.filter((entry) => entry.kind === 'skill')).toEqual([])

    await rm(join(home, 'skills/triage'), { recursive: true, force: true })
    const afterDelete = await botOwnSkillsView(home, 'win32')
    expect(afterDelete.skills).toEqual([])
    expect(afterDelete.agentOnly).toEqual([])
  })

  it('refuses oversized skill trees by file count and byte caps without stalling siblings', async () => {
    await writeText(home, 'skills/ok-skill/SKILL.md', skillDoc('ok-skill'))

    // Exceeds maximumFiles (SKILL.md + maximumFiles assets = maximumFiles + 1 files).
    await writeText(home, 'skills/too-many/SKILL.md', skillDoc('too-many'))
    await mkdir(join(home, 'skills/too-many/assets'), { recursive: true })
    await Promise.all(
      Array.from({ length: SKILL_COPY_LIMITS.maximumFiles }, (_, i) =>
        writeFile(join(home, `skills/too-many/assets/f${i}.txt`), 'x')
      )
    )

    // Exceeds maximumSingleFileBytes.
    await writeText(home, 'skills/too-big/SKILL.md', skillDoc('too-big'))
    await writeFile(
      join(home, 'skills/too-big/blob.bin'),
      Buffer.alloc(SKILL_COPY_LIMITS.maximumSingleFileBytes + 1)
    )

    // Exceeds maximumTotalBytes across valid-sized files.
    await writeText(home, 'skills/too-heavy/SKILL.md', skillDoc('too-heavy'))
    const chunk = Buffer.alloc(SKILL_COPY_LIMITS.maximumSingleFileBytes)
    const chunksNeeded = Math.floor(
      SKILL_COPY_LIMITS.maximumTotalBytes / SKILL_COPY_LIMITS.maximumSingleFileBytes
    )
    await Promise.all(
      Array.from({ length: chunksNeeded + 1 }, (_, i) =>
        writeFile(join(home, `skills/too-heavy/part-${i}.bin`), chunk)
      )
    )

    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })

    expect(await readFile(join(home, '.agents/skills/ok-skill/SKILL.md'), 'utf8')).toContain(
      'Skill ok-skill'
    )
    expect(await lstat(join(home, '.agents/skills/too-many')).catch(() => null)).toBeNull()
    expect(await lstat(join(home, '.agents/skills/too-big')).catch(() => null)).toBeNull()
    expect(await lstat(join(home, '.agents/skills/too-heavy')).catch(() => null)).toBeNull()
    // No leftover staging directories remain after refused copies.
    expect(await readdir(join(home, '.agents/skills'))).toEqual(['ok-skill'])

    // If a user later drops oversized contents into an existing managed copy, preserve it untouched.
    await mkdir(join(home, '.agents/skills/ok-skill/node_modules'), { recursive: true })
    await Promise.all(
      Array.from({ length: SKILL_COPY_LIMITS.maximumFiles }, (_, i) =>
        writeFile(join(home, `.agents/skills/ok-skill/node_modules/m${i}.js`), '0')
      )
    )
    await writeText(home, 'skills/ok-skill/SKILL.md', skillDoc('ok-skill', 'v2'))
    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })

    expect(await readFile(join(home, '.agents/skills/ok-skill/SKILL.md'), 'utf8')).toContain(
      'Steps.'
    )
    // Tracking is retained on over-limit destinations so removing the oversized folder reconciles cleanly.
    expect(await lstat(join(home, '.orca/bot-skill-copies.json')).catch(() => null)).not.toBeNull()
    await rm(join(home, '.agents/skills/ok-skill/node_modules'), { recursive: true, force: true })
    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })
    expect(await readFile(join(home, '.agents/skills/ok-skill/SKILL.md'), 'utf8')).toContain('v2')
  })
})

describe('linkBotOwnSkills', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-bot-own-skill-links-test-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it("removes its links to a deleted skills/ skill, never a user's link or folder", async () => {
    const home = join(root, 'bot-home')
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'
    await writeText(home, 'skills/kept/SKILL.md', skillDoc('kept'))
    await writeText(home, 'skills/gone/SKILL.md', skillDoc('gone'))
    await writeText(home, 'skills/last/SKILL.md', skillDoc('last'))
    // Legacy real agent folders holding the user's dangling link and real folder stay in per-skill mode.
    await mkdir(join(home, '.claude/skills'), { recursive: true })
    await symlink(join(root, 'nowhere'), join(home, '.claude/skills/theirs'), linkType)
    await writeText(home, '.agents/skills/own/SKILL.md', skillDoc('own'))
    await linkBotOwnSkills(home, { agent: 'claude' })

    await rm(join(home, 'skills/gone'), { recursive: true })
    await linkBotOwnSkills(home, { agent: 'claude' })

    for (const folder of ['.claude/skills', '.agents/skills']) {
      expect(await lstat(join(home, folder, 'gone')).catch(() => null)).toBeNull()
      expect((await lstat(join(home, folder, 'kept'))).isSymbolicLink()).toBe(true)
    }
    expect((await lstat(join(home, '.claude/skills/theirs'))).isSymbolicLink()).toBe(true)
    expect(await readFile(join(home, '.agents/skills/own/SKILL.md'), 'utf8')).toContain('own')

    await rm(join(home, 'skills'), { recursive: true })
    await linkBotOwnSkills(home, { agent: 'claude' })

    expect((await readdir(join(home, '.claude/skills'))).sort()).toEqual(['theirs'])
    expect(await readdir(join(home, '.agents/skills'))).toEqual(['own'])
  })

  it('links empty skills/ at launch so mid-chat skills appear immediately and re-runs are idempotent', async () => {
    const home = join(root, 'fresh-home')
    useBotToolCredentialsRoot(join(root, 'credentials'))
    try {
      await writeText(home, 'SOUL.md', '# Bot\n')

      // 0 initial skills still creates skills/ and links both agent skill folders.
      await linkBotOwnSkills(home, { agent: 'claude' })
      const realSkills = await realpath(join(home, 'skills'))
      for (const folder of ['.claude/skills', '.agents/skills']) {
        expect((await lstat(join(home, folder))).isSymbolicLink()).toBe(true)
        expect(await realpath(join(home, folder))).toBe(realSkills)
      }

      // Writing a new skill mid-chat appears under .claude/skills and .agents/skills with no Orca call.
      await writeText(home, 'skills/mid-chat/SKILL.md', skillDoc('mid-chat', 'Added live.'))
      expect(await readFile(join(home, '.claude/skills/mid-chat/SKILL.md'), 'utf8')).toContain(
        'Added live.'
      )
      expect(await readFile(join(home, '.agents/skills/mid-chat/SKILL.md'), 'utf8')).toContain(
        'Added live.'
      )

      const view = await botOwnSkillsView(home)
      expect(view.skills).toEqual([
        {
          name: 'mid-chat',
          description: 'Skill mid-chat',
          folder: await realpath(join(home, 'skills/mid-chat')),
          loadedBy: ['claude', 'agents']
        }
      ])
      expect(view.agentOnly).toEqual([])

      // Share gathers skills/ without a false 'linked' warning for the agent folder links.
      const bot = makeTestBot({ id: 'bot-fresh', name: 'Fresh Bot', agent: 'claude' })
      const shareable = await readBotShareable({ bot, home, automations: [] })
      expect(shareable.skills.map((skill) => skill.name)).toEqual(['mid-chat'])
      expect(shareable.leftOut.filter((entry) => entry.kind === 'skill')).toEqual([])

      // An external symlink placed inside skills/ is one of the bot's skills, and still left out of a share.
      await writeText(root, 'outside/external-guide/SKILL.md', skillDoc('external-guide'))
      await symlink(
        join(root, 'outside/external-guide'),
        join(home, 'skills/external-guide'),
        process.platform === 'win32' ? 'junction' : 'dir'
      )
      const withExternal = await readBotShareable({ bot, home, automations: [] })
      expect(withExternal.skills.map((skill) => skill.name)).toEqual(['mid-chat'])
      expect(withExternal.leftOut.filter((entry) => entry.kind === 'skill')).toEqual([
        { kind: 'skill', name: 'external-guide', why: 'outside-home' }
      ])
      await rm(join(home, 'skills/external-guide'))

      // Re-running chat start is idempotent and leaves the existing directory links untouched.
      const claudeBefore = await lstat(join(home, '.claude/skills'), { bigint: true })
      const agentsBefore = await lstat(join(home, '.agents/skills'), { bigint: true })
      await linkBotOwnSkills(home, { agent: 'claude' })
      await linkBotOwnSkills(home, { agent: 'codex' })
      expect((await lstat(join(home, '.claude/skills'), { bigint: true })).ino).toBe(
        claudeBefore.ino
      )
      expect((await lstat(join(home, '.agents/skills'), { bigint: true })).ino).toBe(
        agentsBefore.ino
      )
    } finally {
      useBotToolCredentialsRoot(null)
    }
  })

  it('migrates per-skill link folders to directory links without losing skills or duplicating entries', async () => {
    const home = join(root, 'migrated-home')
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'
    useBotToolCredentialsRoot(join(root, 'credentials'))
    try {
      await writeText(home, 'SOUL.md', '# Bot\n')
      await writeText(home, 'skills/alpha/SKILL.md', skillDoc('alpha'))
      await writeText(home, 'skills/beta/SKILL.md', skillDoc('beta'))
      const realHome = await realpath(home)

      for (const folder of ['.claude/skills', '.agents/skills']) {
        await mkdir(join(home, folder), { recursive: true })
        await symlink(join(realHome, 'skills/alpha'), join(home, folder, 'alpha'), linkType)
        await symlink(join(realHome, 'skills/beta'), join(home, folder, 'beta'), linkType)
        await symlink(join(realHome, 'skills/deleted'), join(home, folder, 'deleted'), linkType)
      }

      await linkBotOwnSkills(home, { agent: 'claude' })

      const realSkills = await realpath(join(home, 'skills'))
      for (const folder of ['.claude/skills', '.agents/skills']) {
        expect((await lstat(join(home, folder))).isSymbolicLink()).toBe(true)
        expect(await realpath(join(home, folder))).toBe(realSkills)
      }
      expect(await readFile(join(home, 'skills/alpha/SKILL.md'), 'utf8')).toContain('Skill alpha')
      expect(await readFile(join(home, 'skills/beta/SKILL.md'), 'utf8')).toContain('Skill beta')

      // Mid-chat addition after migration appears immediately with no Orca call.
      await writeText(home, 'skills/gamma/SKILL.md', skillDoc('gamma'))
      expect(await readFile(join(home, '.claude/skills/gamma/SKILL.md'), 'utf8')).toContain(
        'Skill gamma'
      )

      const view = await botOwnSkillsView(home)
      expect(view.skills.map((skill) => ({ name: skill.name, loadedBy: skill.loadedBy }))).toEqual([
        { name: 'alpha', loadedBy: ['claude', 'agents'] },
        { name: 'beta', loadedBy: ['claude', 'agents'] },
        { name: 'gamma', loadedBy: ['claude', 'agents'] }
      ])
      expect(view.agentOnly).toEqual([])

      const bot = makeTestBot({ id: 'bot-migrated', name: 'Migrated Bot', agent: 'claude' })
      const shareable = await readBotShareable({ bot, home, automations: [] })
      expect(shareable.skills.map((skill) => skill.name)).toEqual(['alpha', 'beta', 'gamma'])
      expect(shareable.leftOut.filter((entry) => entry.kind === 'skill')).toEqual([])
    } finally {
      useBotToolCredentialsRoot(null)
    }
  })

  it('preserves legacy real skill directories in one agent folder while dir-linking the other', async () => {
    const home = join(root, 'legacy-home')
    await writeText(home, 'skills/shared-skill/SKILL.md', skillDoc('shared-skill'))
    await writeText(home, '.claude/skills/legacy-only/SKILL.md', skillDoc('legacy-only'))

    await linkBotOwnSkills(home, { agent: 'claude' })

    expect((await lstat(join(home, '.claude/skills'))).isSymbolicLink()).toBe(false)
    expect(await readFile(join(home, '.claude/skills/legacy-only/SKILL.md'), 'utf8')).toContain(
      'Skill legacy-only'
    )
    expect((await lstat(join(home, '.claude/skills/shared-skill'))).isSymbolicLink()).toBe(true)
    expect((await lstat(join(home, '.agents/skills'))).isSymbolicLink()).toBe(true)
    expect(await realpath(join(home, '.agents/skills'))).toBe(await realpath(join(home, 'skills')))

    const view = await botOwnSkillsView(home)
    expect(view.skills.map((skill) => skill.name)).toEqual(['shared-skill'])
    expect(view.agentOnly.map((skill) => ({ name: skill.name, loadedBy: skill.loadedBy }))).toEqual(
      [{ name: 'legacy-only', loadedBy: ['claude'] }]
    )
  })

  it('finds the skills behind a linked skills/, also ones added there later, and leaves them as they are', async () => {
    const home = join(root, 'linked-skills-home')
    const shared = join(root, 'shared-skills')
    await mkdir(home)
    await writeText(shared, 'alpha/SKILL.md', skillDoc('alpha'))
    await symlink(shared, join(home, 'skills'), process.platform === 'win32' ? 'junction' : 'dir')

    await linkBotOwnSkills(home, { agent: 'claude' })
    await writeText(shared, 'beta/SKILL.md', skillDoc('beta'))

    for (const folder of ['.claude/skills', '.agents/skills']) {
      expect((await readdir(join(home, folder))).sort()).toEqual(['alpha', 'beta'])
    }
    const realShared = await realpath(shared)
    expect(await botOwnSkillFolders(home)).toEqual([
      join(realShared, 'alpha'),
      join(realShared, 'beta')
    ])

    // Antigravity on Windows gets copies instead, which go when the link does.
    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })
    for (const name of ['alpha', 'beta']) {
      expect((await lstat(join(home, '.agents/skills', name))).isDirectory()).toBe(true)
    }
    await rm(join(home, 'skills'))
    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })

    expect(await readdir(join(home, '.agents/skills'))).toEqual([])
    for (const name of ['alpha', 'beta']) {
      expect(await readdir(join(shared, name))).toEqual(['SKILL.md'])
      expect(await readFile(join(shared, name, 'SKILL.md'), 'utf8')).toBe(skillDoc(name))
    }
  })

  it('never replaces an agent folder that skills/ links to', async () => {
    const home = join(root, 'agent-folder-home')
    await mkdir(join(home, '.agents/skills'), { recursive: true })
    await symlink(
      join(home, '.agents/skills'),
      join(home, 'skills'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )

    await linkBotOwnSkills(home, { agent: 'claude' })
    await writeText(home, 'skills/late/SKILL.md', skillDoc('late'))

    expect((await lstat(join(home, '.agents/skills'))).isDirectory()).toBe(true)
    expect(await readdir(join(home, '.claude/skills'))).toEqual(['late'])
  })

  it('keeps linked project skills separate and discoverable alongside dir-linked own skills', async () => {
    const home = join(root, 'linked-project-home')
    const projectDir = join(root, 'team-repo')
    const linkedFolder = join(root, 'bot-linked-skills', 'bot-1')
    await writeText(home, 'skills/own-skill/SKILL.md', skillDoc('own-skill'))
    await writeText(projectDir, '.claude/skills/team-skill/SKILL.md', skillDoc('team-skill'))
    const repo: Repo = {
      id: 'repo-1',
      path: projectDir,
      displayName: 'team-repo',
      badgeColor: '#000',
      addedAt: 0
    }

    await linkedSkillProjects({ skillProjects: [repo.id] }, [repo], linkedFolder)
    await linkBotOwnSkills(home, { agent: 'claude' })

    const discovered = await discoverSkills({
      homeDir: join(root, 'empty-user-home'),
      cwd: home,
      repos: [],
      linkedSkillsFolder: linkedFolder
    })
    for (const agent of ['claude', 'codex'] as const) {
      const names = discovered.skills
        .filter((skill) => isNativeChatSkillForAgent(agent, skill, discovered))
        .map((skill) => skill.name)
        .sort()
      expect(names).toEqual(['own-skill', 'team-skill'])
    }
    expect((await lstat(join(linkedFolder, '.claude/skills'))).isSymbolicLink()).toBe(false)
  })
})

describe('botOwnSkillFolders', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-bot-own-skill-folders-test-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('hands an agent each skill folder under skills/, following a link to the folder behind it', async () => {
    const home = join(root, 'bot-home')
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'
    await writeText(home, 'skills/mac-control/SKILL.md', skillDoc('mac-control'))
    await writeText(home, 'skills/notes/README.md', 'Not a skill\n')
    await writeText(root, 'outside/external/SKILL.md', skillDoc('external'))
    await symlink(join(root, 'outside/external'), join(home, 'skills/external'), linkType)
    await symlink(join(root, 'outside/gone'), join(home, 'skills/dangling'), linkType)
    await symlink(join(home, 'skills/loop'), join(home, 'skills/loop'), linkType)

    expect(await botOwnSkillFolders(home)).toEqual([
      await realpath(join(root, 'outside/external')),
      await realpath(join(home, 'skills/mac-control'))
    ])
  })
})
