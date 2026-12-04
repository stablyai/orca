import { lstat, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as WindowsRenameRetryModule from '../filesystem/windows-rename-retry'
import type * as ManifestModule from './bot-skill-copy-manifest'

type RenameHook = (
  from: string,
  to: string,
  actual: typeof WindowsRenameRetryModule.renameWithWindowsRetry
) => Promise<void>

type ReadManifestHook = (
  home: string,
  realHome: string,
  actual: typeof ManifestModule.readManagedSkillCopies
) => ReturnType<typeof ManifestModule.readManagedSkillCopies>

const hooks = vi.hoisted(
  (): { rename: RenameHook | null; readManifest: ReadManifestHook | null } => ({
    rename: null,
    readManifest: null
  })
)

vi.mock('../filesystem/windows-rename-retry', async (importOriginal) => {
  const actual = await importOriginal<typeof WindowsRenameRetryModule>()
  return {
    ...actual,
    renameWithWindowsRetry: vi.fn((from: string, to: string) =>
      hooks.rename
        ? hooks.rename(from, to, actual.renameWithWindowsRetry)
        : actual.renameWithWindowsRetry(from, to)
    )
  }
})

vi.mock('./bot-skill-copy-manifest', async (importOriginal) => {
  const actual = await importOriginal<typeof ManifestModule>()
  return {
    ...actual,
    readManagedSkillCopies: vi.fn((home: string, realHome: string) =>
      hooks.readManifest
        ? hooks.readManifest(home, realHome, actual.readManagedSkillCopies)
        : actual.readManagedSkillCopies(home, realHome)
    )
  }
})

import { linkBotOwnSkills } from './bot-own-skills'

const skillDoc = (name: string, body = 'Steps.'): string =>
  `---\nname: ${name}\ndescription: Skill ${name}\n---\n${body}\n`

async function writeText(root: string, rel: string, text: string): Promise<void> {
  const full = join(root, ...rel.split('/'))
  await mkdir(join(full, '..'), { recursive: true })
  await writeFile(full, text, 'utf8')
}

type RawManifestEntry = { digest: string; previousDigest?: string; pendingBackup?: string }

function parseRawEntry(value: unknown): RawManifestEntry {
  if (typeof value !== 'object' || value === null || !('digest' in value)) {
    throw new Error('unexpected manifest entry')
  }
  const digest = typeof value.digest === 'string' ? value.digest : ''
  const previousDigest =
    'previousDigest' in value && typeof value.previousDigest === 'string'
      ? value.previousDigest
      : undefined
  const pendingBackup =
    'pendingBackup' in value && typeof value.pendingBackup === 'string'
      ? value.pendingBackup
      : undefined
  return { digest, previousDigest, pendingBackup }
}

async function readManifestEntries(home: string): Promise<Record<string, RawManifestEntry>> {
  const parsed: unknown = JSON.parse(
    await readFile(join(home, '.orca/bot-skill-copies.json'), 'utf8')
  )
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('entries' in parsed) ||
    typeof parsed.entries !== 'object' ||
    parsed.entries === null
  ) {
    throw new Error('unexpected manifest shape')
  }
  const entries: Record<string, RawManifestEntry> = {}
  for (const [key, value] of Object.entries(parsed.entries)) {
    entries[key] = parseRawEntry(value)
  }
  return entries
}

describe('bot own skills queued follow-up sync and crash recovery', () => {
  let root: string
  let home: string

  beforeEach(async () => {
    hooks.rename = null
    hooks.readManifest = null
    root = await mkdtemp(join(tmpdir(), 'orca-bot-skill-recovery-'))
    home = join(root, 'bot-home')
    await writeText(home, 'SOUL.md', '# Bot\n')
  })

  afterEach(async () => {
    hooks.rename = null
    hooks.readManifest = null
    await rm(root, { recursive: true, force: true })
  })

  it('queues a fresh follow-up pass for a caller arriving after an in-flight sync took its snapshot', async () => {
    await writeText(home, 'skills/first/SKILL.md', skillDoc('first', 'v1'))

    let snapshotTaken!: () => void
    const snapshotTakenPromise = new Promise<void>((resolve) => {
      snapshotTaken = resolve
    })
    let releaseFirstRun!: () => void
    const releaseFirstRunPromise = new Promise<void>((resolve) => {
      releaseFirstRun = resolve
    })

    let readCalls = 0
    hooks.readManifest = async (h, realHome, actual) => {
      readCalls += 1
      if (readCalls === 1) {
        snapshotTaken()
        await releaseFirstRunPromise
      }
      return actual(h, realHome)
    }

    const firstSync = linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })
    await snapshotTakenPromise

    // Skill added after the first sync already enumerated `skills/`.
    await writeText(home, 'skills/late/SKILL.md', skillDoc('late', 'added-mid-flight'))

    // Both callers arrive while the first sync is still in flight; they must share one fresh follow-up pass.
    const secondSync = linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })
    const thirdSync = linkBotOwnSkills(home, { agent: 'codex', platform: 'win32' })

    releaseFirstRun()
    await Promise.all([firstSync, secondSync, thirdSync])

    expect(readCalls).toBe(2)
    expect(await readFile(join(home, '.agents/skills/first/SKILL.md'), 'utf8')).toContain('v1')
    expect(await readFile(join(home, '.agents/skills/late/SKILL.md'), 'utf8')).toContain(
      'added-mid-flight'
    )
    expect((await lstat(join(home, '.agents/skills/late'))).isSymbolicLink()).toBe(false)
  })

  it('records pendingBackup before displacement and recovers both pre-publish and post-publish crashes', async () => {
    await writeText(home, 'skills/triage/SKILL.md', skillDoc('triage', 'v1'))
    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })

    await writeText(home, 'skills/triage/SKILL.md', skillDoc('triage', 'v2'))

    let capturedEntriesBeforeMove: Record<string, RawManifestEntry> | null = null
    let capturedBackupPath: string | null = null
    let capturedWriteAheadRaw: string | null = null
    hooks.rename = async (from, to, actual) => {
      if (basename(from) === 'triage' && basename(to).includes('.orca-old-')) {
        capturedEntriesBeforeMove = await readManifestEntries(home)
        capturedWriteAheadRaw = await readFile(join(home, '.orca/bot-skill-copies.json'), 'utf8')
        capturedBackupPath = to
        await actual(from, to)
        // Simulate an immediate process crash before publishing the staged copy (no rollback ran).
        throw new Error('simulated-crash-after-displacement')
      }
      return actual(from, to)
    }

    // Replace-copy fails during swap; re-create exact hard-crash state (write-ahead manifest, no dest, backup on disk).
    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })
    expect(capturedEntriesBeforeMove).not.toBeNull()
    expect(capturedBackupPath).not.toBeNull()
    expect(capturedEntriesBeforeMove!.triage.pendingBackup).toBe(basename(capturedBackupPath!))

    // Restore exact hard-crash state: write-ahead manifest intact, dest missing, backup present on disk.
    hooks.rename = null
    await writeFile(join(home, '.orca/bot-skill-copies.json'), capturedWriteAheadRaw!, 'utf8')
    const destPath = join(home, '.agents/skills/triage')
    if (await lstat(destPath).catch(() => null)) {
      await rm(destPath, { recursive: true, force: true })
    }
    expect(await lstat(capturedBackupPath!).catch(() => null)).not.toBeNull()

    // Restart recovers the displaced backup, refreshes cleanly to v2, and retires the backup.
    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })
    expect(await readFile(join(home, '.agents/skills/triage/SKILL.md'), 'utf8')).toContain('v2')
    expect(await readdir(join(home, '.agents/skills'))).toEqual(['triage'])
    const afterPrePublishRecovery = await readManifestEntries(home)
    expect(afterPrePublishRecovery.triage.pendingBackup).toBeUndefined()
    expect(afterPrePublishRecovery.triage.previousDigest).toBeUndefined()

    // Now simulate a crash AFTER publishing v3 to dest and BEFORE retiring the pristine v2 backup.
    await writeText(home, 'skills/triage/SKILL.md', skillDoc('triage', 'v3'))
    let postPublishBackup: string | null = null
    let postPublishWriteAhead: string | null = null
    hooks.rename = async (from, to, actual) => {
      if (basename(from) === 'triage' && basename(to).includes('.orca-old-')) {
        postPublishBackup = to
        postPublishWriteAhead = await readFile(join(home, '.orca/bot-skill-copies.json'), 'utf8')
      }
      return actual(from, to)
    }
    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })
    hooks.rename = null

    // Recreate post-publish crash state: dest has v3, pristine backup has v2, write-ahead manifest on disk.
    await writeText(
      home,
      `.agents/skills/${basename(postPublishBackup!)}/SKILL.md`,
      skillDoc('triage', 'v2')
    )
    await writeFile(join(home, '.orca/bot-skill-copies.json'), postPublishWriteAhead!, 'utf8')

    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })
    expect(await readFile(join(home, '.agents/skills/triage/SKILL.md'), 'utf8')).toContain('v3')
    expect(await readdir(join(home, '.agents/skills'))).toEqual(['triage'])
    const afterPostPublishRecovery = await readManifestEntries(home)
    expect(afterPostPublishRecovery.triage.pendingBackup).toBeUndefined()
    expect(afterPostPublishRecovery.triage.previousDigest).toBeUndefined()
  })

  it('preserves pending recovery on failed restore of a user-edited copy during refresh and conflict', async () => {
    await writeText(home, 'skills/triage/SKILL.md', skillDoc('triage', 'v1'))
    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })
    await writeText(home, 'skills/triage/SKILL.md', skillDoc('triage', 'v2'))

    let backupName: string | null = null
    let failRestore = true
    hooks.rename = async (from, to, actual) => {
      if (basename(from) === 'triage' && basename(to).includes('.orca-old-')) {
        backupName = basename(to)
        await actual(from, to)
        // Inject a user edit right after displacement so post-displacement verification rejects overwrite.
        await writeFile(join(to, 'user-edit.txt'), 'keep my work', 'utf8')
        return
      }
      if (backupName && basename(from) === backupName && basename(to) === 'triage' && failRestore) {
        const error = Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
        throw error
      }
      return actual(from, to)
    }

    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })

    expect(backupName).not.toBeNull()
    expect(await lstat(join(home, '.agents/skills/triage')).catch(() => null)).toBeNull()
    expect(await readFile(join(home, '.agents/skills', backupName!, 'user-edit.txt'), 'utf8')).toBe(
      'keep my work'
    )
    const afterFailedRestore = await readManifestEntries(home)
    expect(afterFailedRestore.triage.pendingBackup).toBe(backupName)

    // While restore still fails, next launch must NOT create a fresh copy over `dest` or drop tracking.
    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })
    expect(await lstat(join(home, '.agents/skills/triage')).catch(() => null)).toBeNull()
    expect((await readManifestEntries(home)).triage.pendingBackup).toBe(backupName)

    // If a conflicting folder exists at `dest`, recovery must preserve BOTH `dest` and edited `backup`.
    failRestore = false
    await writeText(home, '.agents/skills/triage/SKILL.md', skillDoc('triage', 'conflict-dest'))
    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })
    expect(await readFile(join(home, '.agents/skills/triage/SKILL.md'), 'utf8')).toContain(
      'conflict-dest'
    )
    expect(await readFile(join(home, '.agents/skills', backupName!, 'user-edit.txt'), 'utf8')).toBe(
      'keep my work'
    )
    expect((await readManifestEntries(home)).triage.pendingBackup).toBe(backupName)

    // Once user resolves the conflict at `dest`, next launch restores the edited backup and drops tracking.
    await rm(join(home, '.agents/skills/triage'), { recursive: true, force: true })
    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })
    expect(await readFile(join(home, '.agents/skills/triage/user-edit.txt'), 'utf8')).toBe(
      'keep my work'
    )
    expect(await readdir(join(home, '.agents/skills'))).toEqual(['triage'])
    expect(await lstat(join(home, '.orca/bot-skill-copies.json')).catch(() => null)).toBeNull()
  })

  it('preserves pending recovery when restoring a user-edited copy fails during prune', async () => {
    await writeText(home, 'skills/triage/SKILL.md', skillDoc('triage', 'v1'))
    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })
    await rm(join(home, 'skills/triage'), { recursive: true, force: true })

    let trashName: string | null = null
    let failRestore = true
    hooks.rename = async (from, to, actual) => {
      if (basename(from) === 'triage' && basename(to).includes('.orca-old-')) {
        trashName = basename(to)
        await actual(from, to)
        await writeFile(join(to, 'user-note.txt'), 'do not lose', 'utf8')
        return
      }
      if (trashName && basename(from) === trashName && basename(to) === 'triage' && failRestore) {
        const error = Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
        throw error
      }
      return actual(from, to)
    }

    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })

    expect(trashName).not.toBeNull()
    expect(await lstat(join(home, '.agents/skills/triage')).catch(() => null)).toBeNull()
    expect((await readManifestEntries(home)).triage.pendingBackup).toBe(trashName)

    // Next launch once unlocked restores the user-edited folder to `dest` and clears the manifest.
    failRestore = false
    await linkBotOwnSkills(home, { agent: 'antigravity', platform: 'win32' })
    expect(await readFile(join(home, '.agents/skills/triage/user-note.txt'), 'utf8')).toBe(
      'do not lose'
    )
    expect(await readdir(join(home, '.agents/skills'))).toEqual(['triage'])
    expect(await lstat(join(home, '.orca/bot-skill-copies.json')).catch(() => null)).toBeNull()
  })
})
