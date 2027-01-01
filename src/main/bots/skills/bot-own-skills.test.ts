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
import {
  botOwnSkillFolders,
  botOwnSkillsView,
  botOwnSkillTexts,
  linkBotOwnSkills
} from './bot-own-skills'
import { MAX_SKILL_COPY_DEPTH, SKILL_COPY_LIMITS } from './bot-skill-copy-tree'
import { makeTestBot } from '../core/bot.test-fixture'
import { useBotToolCredentialsRoot } from '../tools/bot-tool-credentials'
import { readBotShareable } from '../sharing/bot-share-sources'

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

  it('exposes the bot-owned skill in the GJC project root and in Settings', async () => {
    await writeText(home, 'skills/triage/SKILL.md', skillDoc('triage', 'Read the queue.'))
    await linkBotOwnSkills(home, { agent: 'gajae-code' })
    expect(await readFile(join(home, '.gjc', 'skills', 'triage', 'SKILL.md'), 'utf8')).toContain(
      'Read the queue.'
    )
    expect((await botOwnSkillsView(home)).skills).toEqual([
      expect.objectContaining({ name: 'triage', loadedBy: ['claude', 'agents', 'gajae-code'] })
    ])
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

    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })

    expect((await lstat(join(home, '.agents/skills/triage'))).isSymbolicLink()).toBe(false)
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

  it('reads the text of real skills only: no link out of the home, no odd or unreadable one', async () => {
    const home = join(root, 'bot-home')
    await mkdir(home, { recursive: true })
    expect(await botOwnSkillTexts(home)).toEqual([])

    await writeText(home, 'skills/notes/SKILL.md', skillDoc('notes', 'Group by area.'))
    await writeText(home, 'skills/plain/SKILL.md', 'No name or description here.\n')
    await mkdir(join(home, 'skills/folder/SKILL.md'), { recursive: true })
    await writeText(root, 'outside/external/SKILL.md', skillDoc('external', 'PRIVATE'))
    await symlink(
      join(root, 'outside/external'),
      join(home, 'skills/external'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )
    // Windows needs a privilege for file links, and has no mode that stops its owner reading.
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      await mkdir(join(home, 'skills/linked'))
      await symlink(
        join(root, 'outside/external/SKILL.md'),
        join(home, 'skills/linked/SKILL.md'),
        'file'
      )
      await writeText(home, 'skills/locked/SKILL.md', skillDoc('locked'))
      await chmod(join(home, 'skills/locked/SKILL.md'), 0o000)
    }

    expect(await botOwnSkillTexts(home)).toEqual([
      { name: 'notes', description: 'Skill notes', body: 'Group by area.' }
    ])
  })
})
