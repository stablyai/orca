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
import { MAX_SKILL_COPY_DEPTH, SKILL_COPY_LIMITS } from './bot-skill-copy-tree'
import { makeTestBot } from './bot.test-fixture'
import { useBotToolCredentialsRoot } from './bot-tool-credentials'
import { readBotShareable } from './sharing/bot-share-sources'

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
    const claudeEntry = await lstat(join(home, '.claude/skills/triage'))
    expect(claudeEntry.isSymbolicLink()).toBe(true)

    const posixHome = join(root, 'posix-home')
    await writeText(posixHome, 'skills/triage/SKILL.md', skillDoc('triage'))
    await linkBotOwnSkills(posixHome, { agent: 'antigravity', platform: 'darwin' })
    expect((await lstat(join(posixHome, '.agents/skills/triage'))).isSymbolicLink()).toBe(true)

    const winClaudeHome = join(root, 'win-claude-home')
    await writeText(winClaudeHome, 'skills/triage/SKILL.md', skillDoc('triage'))
    await linkBotOwnSkills(winClaudeHome, { agent: 'claude', platform: 'win32' })
    expect((await lstat(join(winClaudeHome, '.agents/skills/triage'))).isSymbolicLink()).toBe(true)
  })

  it('replaces an existing skill link to skills/<name>, never external links or user folders', async () => {
    await writeText(home, 'skills/triage/SKILL.md', skillDoc('triage'))
    await writeText(home, 'skills/user-owned/SKILL.md', skillDoc('user-owned', 'From skills/'))
    await writeText(home, 'skills/external/SKILL.md', skillDoc('external', 'From skills/'))
    await writeText(root, 'outside/external/SKILL.md', skillDoc('external', 'From outside'))

    await linkBotOwnSkills(home, { agent: 'claude', platform: 'win32' })
    expect((await lstat(join(home, '.agents/skills/triage'))).isSymbolicLink()).toBe(true)

    await rm(join(home, '.agents/skills/user-owned'), { force: true })
    await writeText(
      home,
      '.agents/skills/user-owned/SKILL.md',
      skillDoc('user-owned', 'Manual local copy')
    )
    await rm(join(home, '.agents/skills/external'), { force: true })
    await symlink(
      join(root, 'outside/external'),
      join(home, '.agents/skills/external'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )

    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })

    expect((await lstat(join(home, '.agents/skills/triage'))).isSymbolicLink()).toBe(false)
    expect(await readFile(join(home, '.agents/skills/user-owned/SKILL.md'), 'utf8')).toContain(
      'Manual local copy'
    )
    expect((await lstat(join(home, '.agents/skills/external'))).isSymbolicLink()).toBe(true)
    expect(await realpath(join(home, '.agents/skills/external'))).toBe(
      await realpath(join(root, 'outside/external'))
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
    await linkBotOwnSkills(home, { agent: 'claude' })
    // The user's: a dangling link elsewhere, and their own folder.
    await symlink(join(root, 'nowhere'), join(home, '.claude/skills/theirs'), linkType)
    await writeText(home, '.agents/skills/own/SKILL.md', skillDoc('own'))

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
})

describe('botOwnSkillFolders', () => {
  let root: string

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'orca-bot-own-skill-folders-test-'))
  })

  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('hands an agent only the real skill folders under skills/, never a link out of the home', async () => {
    const home = join(root, 'bot-home')
    await writeText(home, 'skills/mac-control/SKILL.md', skillDoc('mac-control'))
    await writeText(home, 'skills/notes/README.md', 'Not a skill\n')
    await writeText(root, 'outside/external/SKILL.md', skillDoc('external'))
    await symlink(
      join(root, 'outside/external'),
      join(home, 'skills/external'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )

    expect(await botOwnSkillFolders(home)).toEqual([
      await realpath(join(home, 'skills/mac-control'))
    ])
  })
})
