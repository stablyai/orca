import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  linkSync,
  statSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createClaudeProfileReport } from '../claude-profile-report'
import { describeClaudeProfile } from '../claude-profile-paths'
import { mergeClaudeProfileDirectory, shareClaudeProfileHistory } from './claude-profile-history'
import { provisionClaudeAccountProfile } from './claude-profile-setup'
import { syncClaudeProfileSettings } from './claude-profile-settings'
import type { ClaudeProfileSettingsWrite } from './claude-profile-settings-digests'
import {
  restoreClaudeProfileSettings,
  snapshotClaudeProfileSettings
} from './claude-profile-settings-snapshot'
import {
  claudeProfileSourceChanged,
  readClaudeProfileSource,
  readClaudeProfileSourceRecord,
  releaseClaudeProfileSource,
  sameClaudeProfilePath,
  writeClaudeProfileSource
} from './claude-profile-source'

let root: string | undefined

afterEach(() => {
  if (root) {
    rmSync(root, { recursive: true, force: true })
    root = undefined
  }
})

function fixture() {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-claude-config-dir-')))
  const userHome = join(root, 'home')
  const work = join(userHome, '.claude')
  const personal = join(userHome, '.claude-personal')
  mkdirSync(join(work, 'skills', 'work-skill'), { recursive: true })
  mkdirSync(join(work, 'agents'), { recursive: true })
  mkdirSync(join(work, 'projects', '-repo'), { recursive: true })
  writeFileSync(join(work, 'projects', '-repo', 'chat.jsonl'), 'work chat\n')
  writeFileSync(join(work, 'CLAUDE.md'), 'work memory\n')
  writeFileSync(join(work, 'settings.json'), JSON.stringify({ model: 'work', theme: 'dark' }))
  mkdirSync(join(personal, 'skills', 'personal-skill'), { recursive: true })
  writeFileSync(join(personal, 'settings.json'), JSON.stringify({ model: 'personal' }))
  const dataRoot = join(root, 'data')
  const profile = describeClaudeProfile(dataRoot, 'acct', {
    executionHostId: 'local',
    runtime: 'host'
  })
  const setUp = (accountConfigDir?: string) =>
    provisionClaudeAccountProfile({
      dataRoot,
      profile,
      userHome,
      accountConfigDir,
      installHooks: null
    })
  return { userHome, work, personal, home: profile.home, setUp }
}

describe('Claude account config folder', () => {
  it('re-points a prepared account to the chosen folder and back without moving files', async () => {
    const { work, personal, home, setUp } = fixture()
    expect((await setUp()).outcome).toBe('prepared')
    expect(realpathSync(join(home, 'skills'))).toBe(join(work, 'skills'))
    expect(readFileSync(join(home, 'CLAUDE.md'), 'utf8')).toBe('@~/.claude/CLAUDE.md\n')

    expect((await setUp(personal)).outcome).toBe('prepared')
    expect(realpathSync(join(home, 'skills'))).toBe(join(personal, 'skills'))
    expect(realpathSync(join(home, 'projects'))).toBe(join(personal, 'projects'))
    // Nothing from the work folder may follow the account into the personal one.
    expect(existsSync(join(home, 'agents'))).toBe(false)
    expect(existsSync(join(home, 'CLAUDE.md'))).toBe(false)
    expect(JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'))).toEqual({
      model: 'personal'
    })
    expect(readFileSync(join(work, 'projects', '-repo', 'chat.jsonl'), 'utf8')).toBe('work chat\n')
    expect(existsSync(join(personal, 'projects', '-repo'))).toBe(false)

    expect((await setUp()).outcome).toBe('prepared')
    expect(realpathSync(join(home, 'skills'))).toBe(join(work, 'skills'))
    expect(realpathSync(join(home, 'agents'))).toBe(join(work, 'agents'))
    expect(realpathSync(join(home, 'projects'))).toBe(join(work, 'projects'))
    expect(readFileSync(join(home, 'CLAUDE.md'), 'utf8')).toBe('@~/.claude/CLAUDE.md\n')
  })

  it('re-points links into a chosen folder that was deleted since', async () => {
    const { work, personal, home, setUp } = fixture()
    expect((await setUp(personal)).outcome).toBe('prepared')
    rmSync(personal, { recursive: true, force: true })
    const report = await setUp()
    expect(report.outcome).toBe('prepared')
    expect(report.warnings).toEqual([])
    expect(realpathSync(join(home, 'skills'))).toBe(join(work, 'skills'))
    expect(realpathSync(join(home, 'projects'))).toBe(join(work, 'projects'))
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'leaves a chosen folder that became unreadable without keeping links into it',
    async () => {
      const { work, personal, home, setUp } = fixture()
      expect((await setUp(personal)).outcome).toBe('prepared')
      chmodSync(personal, 0o000)
      try {
        expect((await setUp()).outcome).toBe('prepared')
        expect(realpathSync(join(home, 'skills'))).toBe(join(work, 'skills'))
        expect(realpathSync(join(home, 'projects'))).toBe(join(work, 'projects'))
        expect(await readClaudeProfileSource(home)).toBe(work)
      } finally {
        chmodSync(personal, 0o700)
      }
    }
  )

  it('releases a prompt history hardlink into the old folder', async () => {
    const { work, personal, home } = fixture()
    mkdirSync(home, { recursive: true })
    writeFileSync(join(work, 'history.jsonl'), 'work prompt\n')
    writeFileSync(join(personal, 'history.jsonl'), 'personal prompt\n')
    // How Windows shares prompt history, with the identity it records beside the link.
    linkSync(join(work, 'history.jsonl'), join(home, 'history.jsonl'))
    const linked = statSync(join(home, 'history.jsonl'), { bigint: true })
    writeFileSync(join(home, 'history.jsonl.orca-profile-link'), `${linked.dev}:${linked.ino}\n`)
    expect(await releaseClaudeProfileSource(home, work, personal)).toBe(true)
    expect(existsSync(join(home, 'history.jsonl'))).toBe(false)
    expect(existsSync(join(home, 'history.jsonl.orca-profile-link'))).toBe(false)
    expect(readFileSync(join(work, 'history.jsonl'), 'utf8')).toBe('work prompt\n')

    // Also releases the hardlink when the old folder was already deleted (no stale conflict left).
    linkSync(join(work, 'history.jsonl'), join(home, 'history.jsonl'))
    writeFileSync(join(home, 'history.jsonl.orca-profile-link'), `${linked.dev}:${linked.ino}\n`)
    rmSync(work, { recursive: true, force: true })
    expect(await releaseClaudeProfileSource(home, work, personal)).toBe(true)
    expect(existsSync(join(home, 'history.jsonl'))).toBe(false)
    expect(existsSync(join(home, 'history.jsonl.orca-profile-link'))).toBe(false)
  })

  it("releases personal skills linked one by one into the old folder, keeping the account's own", async () => {
    const { work, personal, home } = fixture()
    mkdirSync(join(work, 'skills', 'old-skill'), { recursive: true })
    mkdirSync(join(personal, 'skills', 'new-skill'), { recursive: true })
    mkdirSync(join(home, 'skills', 'own-skill'), { recursive: true })
    const type = process.platform === 'win32' ? 'junction' : 'dir'
    symlinkSync(join(work, 'skills', 'old-skill'), join(home, 'skills', 'old-skill'), type)
    symlinkSync(join(personal, 'skills', 'new-skill'), join(home, 'skills', 'new-skill'), type)
    expect(await releaseClaudeProfileSource(home, work, personal)).toBe(true)
    expect(readdirSync(join(home, 'skills')).sort()).toEqual(['new-skill', 'own-skill'])
    expect(existsSync(join(work, 'skills', 'old-skill'))).toBe(true)
  })

  it('drops copied files from a custom folder even after the old folder edited or deleted them', async () => {
    const { userHome, personal, home, setUp } = fixture()
    const customA = join(userHome, '.claude-a')
    mkdirSync(customA, { recursive: true })
    writeFileSync(join(customA, 'CLAUDE.md'), 'memory v1\n')
    writeFileSync(join(customA, 'keybindings.json'), '{"v":1}\n')
    writeFileSync(join(customA, 'custom-note.txt'), 'original\n')
    expect((await setUp(customA)).outcome).toBe('prepared')
    expect(readFileSync(join(home, 'CLAUDE.md'), 'utf8')).toBe('memory v1\n')

    // Old folder changes before switching; user also customizes custom-note.txt inside the profile.
    writeFileSync(join(customA, 'CLAUDE.md'), 'memory v2\n')
    rmSync(join(customA, 'keybindings.json'))
    writeFileSync(join(home, 'custom-note.txt'), 'account-specific\n')

    expect((await setUp(personal)).outcome).toBe('prepared')
    expect(existsSync(join(home, 'CLAUDE.md'))).toBe(false)
    expect(existsSync(join(home, 'keybindings.json'))).toBe(false)
    expect(readFileSync(join(home, 'custom-note.txt'), 'utf8')).toBe('account-specific\n')
  })

  it('keeps copied-file digests across same-source refreshes so a later switch still drops them', async () => {
    const { userHome, personal, home, setUp } = fixture()
    const customA = join(userHome, '.claude-a')
    mkdirSync(customA, { recursive: true })
    writeFileSync(join(customA, 'CLAUDE.md'), 'memory v1\n')
    writeFileSync(join(customA, 'keybindings.json'), '{"v":1}\n')
    expect((await setUp(customA)).outcome).toBe('prepared')

    // Source deletes both files and a same-source refresh runs before switching away.
    rmSync(join(customA, 'CLAUDE.md'))
    rmSync(join(customA, 'keybindings.json'))
    expect((await setUp(customA)).outcome).toBe('prepared')
    expect(existsSync(join(home, 'CLAUDE.md'))).toBe(true)

    expect((await setUp(personal)).outcome).toBe('prepared')
    expect(existsSync(join(home, 'CLAUDE.md'))).toBe(false)
    expect(existsSync(join(home, 'keybindings.json'))).toBe(false)
  })

  it.skipIf(process.platform === 'win32')(
    'drops an old copied file when the new folder has only a dangling symlink of that name',
    async () => {
      const { userHome, personal, home, setUp } = fixture()
      const customA = join(userHome, '.claude-a')
      mkdirSync(customA, { recursive: true })
      writeFileSync(join(customA, 'CLAUDE.md'), 'memory from A\n')
      expect((await setUp(customA)).outcome).toBe('prepared')

      symlinkSync(join(personal, 'missing-target.md'), join(personal, 'CLAUDE.md'))
      expect((await setUp(personal)).outcome).toBe('prepared')
      expect(existsSync(join(home, 'CLAUDE.md'))).toBe(false)
    }
  )

  it('replaces a copy made before copies were recorded, and keeps one the user edited', async () => {
    const { userHome, personal, home, setUp } = fixture()
    const customA = join(userHome, '.claude-a')
    mkdirSync(customA, { recursive: true })
    expect((await setUp()).outcome).toBe('prepared')
    rmSync(join(dirname(home), 'CLAUDE.md.copied'))
    // The account's copy is newer than the chosen folder's file, as for a long-used folder.
    writeFileSync(join(personal, 'CLAUDE.md'), 'personal memory\n')
    utimesSync(join(personal, 'CLAUDE.md'), new Date(0), new Date(0))
    expect((await setUp(personal)).outcome).toBe('prepared')
    expect(readFileSync(join(home, 'CLAUDE.md'), 'utf8')).toBe('personal memory\n')

    writeFileSync(join(home, 'CLAUDE.md'), 'edited in the account\n')
    writeFileSync(join(customA, 'CLAUDE.md'), 'memory from A\n')
    expect((await setUp(customA)).outcome).toBe('prepared')
    expect(readFileSync(join(home, 'CLAUDE.md'), 'utf8')).toBe('edited in the account\n')
  })

  it('refuses a folder switch when the new folder has malformed settings.json and keeps the old source', async () => {
    const { work, personal, home, setUp } = fixture()
    expect((await setUp(work)).outcome).toBe('prepared')
    writeFileSync(join(personal, 'settings.json'), '{not-valid-json')

    const report = await setUp(personal)
    expect(report.outcome).toBe('refused')
    expect(report.surfaces['settings.json']).toBe('failed')
    expect(await readClaudeProfileSource(home)).toBe(work)
    expect(realpathSync(join(home, 'skills'))).toBe(join(work, 'skills'))
    expect(JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'))).toEqual({
      model: 'work',
      theme: 'dark'
    })
  })

  it('restores old links and settings overrides when target-side settings sync fails after teardown', async () => {
    const { work, personal, home, setUp } = fixture()
    expect((await setUp(work)).outcome).toBe('prepared')
    writeFileSync(
      join(home, 'settings.json'),
      JSON.stringify({ model: 'work', theme: 'dark', localOverride: 'keep-me' })
    )

    // Force target-side settings sync failure after settings.json was rewritten to `personal`.
    const syncRecord = join(dirname(home), 'settings-sync.json')
    rmSync(syncRecord, { force: true })
    mkdirSync(syncRecord)

    const report = await setUp(personal)
    expect(report.outcome).toBe('refused')
    expect(report.surfaces['settings.json']).toBe('failed')
    expect(await readClaudeProfileSource(home)).toBe(work)
    expect(realpathSync(join(home, 'skills'))).toBe(join(work, 'skills'))
    expect(realpathSync(join(home, 'projects'))).toBe(join(work, 'projects'))
    expect(JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'))).toEqual({
      model: 'work',
      theme: 'dark',
      localOverride: 'keep-me'
    })

    // Even if a crash left pendingSource pointing to `personal` with B links in place, retry reconciles.
    rmSync(syncRecord, { recursive: true, force: true })
    rmSync(join(home, 'skills'), { recursive: true, force: true })
    symlinkSync(
      join(personal, 'skills'),
      join(home, 'skills'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )
    await writeClaudeProfileSource(home, work, process.platform, {}, { source: personal })
    expect(await claudeProfileSourceChanged(home, work, work)).toBe(true)
    expect((await setUp(work)).outcome).toBe('prepared')
    expect(realpathSync(join(home, 'skills'))).toBe(join(work, 'skills'))
    expect(await claudeProfileSourceChanged(home, work, work)).toBe(false)
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'keeps existing pendingSource and digests until its release succeeds before switching to a third folder',
    async () => {
      const { userHome, work, personal, home, setUp } = fixture()
      const third = join(userHome, '.claude-third')
      mkdirSync(third, { recursive: true })
      expect((await setUp(work)).outcome).toBe('prepared')

      const personalMemory = 'personal memory\n'
      const digest = createHash('sha256').update(personalMemory).digest('hex')
      writeFileSync(join(home, 'CLAUDE.md'), personalMemory)
      await writeClaudeProfileSource(
        home,
        work,
        process.platform,
        {},
        { source: personal, copiedFiles: { 'CLAUDE.md': digest } }
      )
      rmSync(personal, { recursive: true, force: true })

      // Make home non-writable so releasing `personal`'s copy fails once.
      chmodSync(home, 0o500)
      try {
        expect((await setUp(third)).outcome).toBe('refused')
        const record = await readClaudeProfileSourceRecord(home)
        expect(record?.pendingSource).toBe(personal)
        expect(record?.pendingCopiedFiles).toEqual({ 'CLAUDE.md': digest })
      } finally {
        chmodSync(home, 0o700)
      }

      // Once writable again, retry drops `personal`'s copy using the preserved digest and switches to `third`.
      expect((await setUp(third)).outcome).toBe('prepared')
      expect(existsSync(join(home, 'CLAUDE.md'))).toBe(false)
      expect((await readClaudeProfileSourceRecord(home))?.pendingSource).toBeUndefined()
    }
  )

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'refuses a switch before mutating links when writing pendingSource fails',
    async () => {
      const { work, personal, home, setUp } = fixture()
      expect((await setUp(work)).outcome).toBe('prepared')

      const accountDir = dirname(home)
      chmodSync(accountDir, 0o500)
      try {
        expect((await setUp(personal)).outcome).toBe('refused')
        expect(realpathSync(join(home, 'skills'))).toBe(join(work, 'skills'))
        expect(await readClaudeProfileSource(home)).toBe(work)
      } finally {
        chmodSync(accountDir, 0o700)
      }
    }
  )

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'retains pendingSource when rollback reports a failed surface',
    async () => {
      const { userHome, personal, home, setUp } = fixture()
      const customA = join(userHome, '.claude-a')
      mkdirSync(customA, { recursive: true })
      writeFileSync(join(customA, 'CLAUDE.md'), 'memory A\n')
      writeFileSync(join(customA, 'settings.json'), JSON.stringify({ model: 'a' }))
      writeFileSync(join(personal, 'CLAUDE.md'), 'memory B\n')
      expect((await setUp(customA)).outcome).toBe('prepared')

      // Block settings sync to force rollback, and make A's CLAUDE.md unreadable so rollback returns failed.
      const syncRecord = join(dirname(home), 'settings-sync.json')
      rmSync(syncRecord, { force: true })
      mkdirSync(syncRecord)
      chmodSync(join(customA, 'CLAUDE.md'), 0o000)
      try {
        expect((await setUp(personal)).outcome).toBe('refused')
        const record = await readClaudeProfileSourceRecord(home)
        expect(record?.pendingSource).toBe(personal)
        expect(await claudeProfileSourceChanged(home, customA, customA)).toBe(true)
      } finally {
        chmodSync(join(customA, 'CLAUDE.md'), 0o600)
        rmSync(syncRecord, { recursive: true, force: true })
      }

      // Once readable, retry reconciles A's memory and clears pendingSource.
      expect((await setUp(customA)).outcome).toBe('prepared')
      expect(readFileSync(join(home, 'CLAUDE.md'), 'utf8')).toBe('memory A\n')
      expect(await claudeProfileSourceChanged(home, customA, customA)).toBe(false)
    }
  )

  it('reconciles settings rollback with newer account-local edits and protects absent-snapshot creations', async () => {
    const { personal, home } = fixture()
    mkdirSync(home, { recursive: true })
    const settingsPath = join(home, 'settings.json')
    const syncPath = join(dirname(home), 'settings-sync.json')

    // Case 1: Pre-existing settings + concurrent edits after this attempt wrote `personal`.
    writeFileSync(
      settingsPath,
      JSON.stringify({
        model: 'work',
        theme: 'dark',
        localOverride: 'keep-me',
        env: { ANTHROPIC_BASE_URL: 'https://a.invalid', ANTHROPIC_API_KEY: 'acct-key' }
      })
    )
    writeFileSync(
      join(personal, 'settings.json'),
      JSON.stringify({ model: 'personal', env: { ANTHROPIC_BASE_URL: 'https://b.invalid' } })
    )
    const snapshot = await snapshotClaudeProfileSettings(home)
    let write: ClaudeProfileSettingsWrite | null = null
    await syncClaudeProfileSettings(
      join(personal, 'settings.json'),
      settingsPath,
      syncPath,
      'normal',
      undefined,
      (entry) => {
        write = entry
      }
    )
    // Running Claude saves a new top-level key and a new env key after the attempt wrote.
    const afterAttempt = JSON.parse(readFileSync(settingsPath, 'utf8'))
    writeFileSync(
      settingsPath,
      JSON.stringify({
        ...afterAttempt,
        effort: 'high',
        env: { ...afterAttempt.env, EXTRA_FLAG: '1' }
      })
    )
    expect(await restoreClaudeProfileSettings(snapshot, write)).toBe(true)
    expect(JSON.parse(readFileSync(settingsPath, 'utf8'))).toEqual({
      model: 'work',
      theme: 'dark',
      localOverride: 'keep-me',
      effort: 'high',
      env: {
        ANTHROPIC_BASE_URL: 'https://a.invalid',
        ANTHROPIC_API_KEY: 'acct-key',
        EXTRA_FLAG: '1'
      }
    })

    // Case 2: Running Claude overwrites the same key (`model`) after this attempt wrote it.
    writeFileSync(settingsPath, JSON.stringify({ ...afterAttempt, model: 'opus' }))
    expect(await restoreClaudeProfileSettings(snapshot, write)).toBe(true)
    expect(JSON.parse(readFileSync(settingsPath, 'utf8'))).toMatchObject({
      model: 'opus',
      theme: 'dark',
      localOverride: 'keep-me'
    })

    // Case 2b: Attempt created `env`; rollback drops its key but keeps the running Claude's key.
    writeFileSync(settingsPath, JSON.stringify({ model: 'work' }))
    writeFileSync(
      join(personal, 'settings.json'),
      JSON.stringify({ model: 'personal', env: { SHARED_FLAG: 'B' } })
    )
    const noEnvSnapshot = await snapshotClaudeProfileSettings(home)
    let envWrite: ClaudeProfileSettingsWrite | null = null
    await syncClaudeProfileSettings(
      join(personal, 'settings.json'),
      settingsPath,
      syncPath,
      'normal',
      undefined,
      (entry) => {
        envWrite = entry
      }
    )
    const envAttempt = JSON.parse(readFileSync(settingsPath, 'utf8'))
    expect(envAttempt.env).toEqual({ SHARED_FLAG: 'B' })
    writeFileSync(
      settingsPath,
      JSON.stringify({ ...envAttempt, env: { ...envAttempt.env, LOCAL_FLAG: 'keep' } })
    )
    expect(await restoreClaudeProfileSettings(noEnvSnapshot, envWrite)).toBe(true)
    expect(JSON.parse(readFileSync(settingsPath, 'utf8'))).toEqual({
      model: 'work',
      env: { LOCAL_FLAG: 'keep' }
    })
    // With no concurrent key, the created `env` is dropped entirely.
    writeFileSync(settingsPath, JSON.stringify(envAttempt))
    expect(await restoreClaudeProfileSettings(noEnvSnapshot, envWrite)).toBe(true)
    expect(JSON.parse(readFileSync(settingsPath, 'utf8'))).toEqual({ model: 'work' })

    // Case 3: Absent snapshot — never delete a file created by a running Claude.
    rmSync(settingsPath, { force: true })
    rmSync(syncPath, { force: true })
    const absentSnapshot = await snapshotClaudeProfileSettings(home)
    // 3a: Attempt never wrote settings.json; Claude created it meanwhile.
    writeFileSync(settingsPath, JSON.stringify({ effort: 'max' }))
    expect(await restoreClaudeProfileSettings(absentSnapshot, null)).toBe(true)
    expect(JSON.parse(readFileSync(settingsPath, 'utf8'))).toEqual({ effort: 'max' })

    // 3b: Attempt created settings.json, then Claude added `effort: 'high'`.
    rmSync(settingsPath, { force: true })
    let createdWrite: ClaudeProfileSettingsWrite | null = null
    await syncClaudeProfileSettings(
      join(personal, 'settings.json'),
      settingsPath,
      syncPath,
      'normal',
      undefined,
      (entry) => {
        createdWrite = entry
      }
    )
    writeFileSync(
      settingsPath,
      JSON.stringify({ ...JSON.parse(readFileSync(settingsPath, 'utf8')), effort: 'high' })
    )
    expect(await restoreClaudeProfileSettings(absentSnapshot, createdWrite)).toBe(true)
    expect(JSON.parse(readFileSync(settingsPath, 'utf8'))).toEqual({ effort: 'high' })

    // 3c: Attempt created settings.json and nobody else touched it — rollback deletes it cleanly.
    rmSync(settingsPath, { force: true })
    rmSync(syncPath, { force: true })
    let untouchedWrite: ClaudeProfileSettingsWrite | null = null
    await syncClaudeProfileSettings(
      join(personal, 'settings.json'),
      settingsPath,
      syncPath,
      'normal',
      undefined,
      (entry) => {
        untouchedWrite = entry
      }
    )
    expect(await restoreClaudeProfileSettings(absentSnapshot, untouchedWrite)).toBe(true)
    expect(existsSync(settingsPath)).toBe(false)
  })

  it('keeps history merges left unfinished for the old folder out of a newly chosen one, until it returns', async () => {
    const { work, personal, home, setUp } = fixture()
    // The account's own transcript conflicts with work's, so the merge into work keeps it staged.
    mkdirSync(join(home, 'projects', '-repo'), { recursive: true })
    writeFileSync(join(home, 'projects', '-repo', 'chat.jsonl'), 'account chat\n')
    writeFileSync(join(home, 'history.jsonl'), 'account prompt\n')
    expect((await setUp()).outcome).toBe('prepared')
    expect(existsSync(join(home, 'projects.orca-profile-merge', '-repo', 'chat.jsonl'))).toBe(true)
    // A writer still holding the old prompt file appends after it was drained into work.
    writeFileSync(join(home, 'history.jsonl.orca-profile-merge'), 'account prompt\nlate prompt\n')
    // An interrupted merge left a transcript work does not have yet.
    writeFileSync(join(home, 'projects.orca-profile-merge', '-repo', 'late.jsonl'), 'late chat\n')

    expect((await setUp(personal)).outcome).toBe('prepared')
    expect(existsSync(join(personal, 'projects', '-repo'))).toBe(false)
    expect(readFileSync(join(personal, 'history.jsonl'), 'utf8')).not.toContain('prompt')
    expect(readFileSync(join(work, 'projects', '-repo', 'chat.jsonl'), 'utf8')).toBe('work chat\n')
    const kept = readdirSync(home)
    expect(kept).not.toContain('projects.orca-profile-merge')
    expect(kept).not.toContain('history.jsonl.orca-profile-merge')
    expect(kept).not.toContain('history.jsonl.orca-profile-merge.offset')
    const transcripts = kept.find((name) =>
      /^projects\.\d+\.[0-9a-f]{8}\.orca-profile-merge$/.test(name)
    )
    const prompts = kept.find((name) =>
      /^history\.jsonl\.\d+\.[0-9a-f]{8}\.orca-profile-merge$/.test(name)
    )
    expect(readFileSync(join(home, transcripts!, '-repo', 'chat.jsonl'), 'utf8')).toBe(
      'account chat\n'
    )
    expect(readFileSync(join(home, prompts!), 'utf8')).toContain('late prompt')
    expect(existsSync(join(home, `${prompts}.offset`))).toBe(true)

    // Back on work, its waiting merges finish there; the real conflict waits again.
    expect((await setUp()).outcome).toBe('prepared')
    expect(readFileSync(join(work, 'history.jsonl'), 'utf8')).toContain('late prompt')
    expect(readFileSync(join(work, 'projects', '-repo', 'late.jsonl'), 'utf8')).toBe('late chat\n')
    expect(existsSync(join(personal, 'projects', '-repo'))).toBe(false)
    expect(
      readFileSync(join(home, 'projects.orca-profile-merge', '-repo', 'chat.jsonl'), 'utf8')
    ).toBe('account chat\n')
    expect(
      readdirSync(home).filter((name) => /\.\d+\.[0-9a-f]{8}\.orca-profile-merge/.test(name))
    ).toEqual([])
  })

  it("keeps the old folder's staging out of the new one when an interrupted switch is retried", async () => {
    const { work, personal, home, setUp } = fixture()
    mkdirSync(join(home, 'projects', '-repo'), { recursive: true })
    writeFileSync(join(home, 'projects', '-repo', 'chat.jsonl'), 'account chat\n')
    expect((await setUp()).outcome).toBe('prepared')
    expect(existsSync(join(home, 'projects.orca-profile-merge', '-repo', 'chat.jsonl'))).toBe(true)
    // What a quit right after the switch was recorded leaves behind.
    await writeClaudeProfileSource(home, work, process.platform, {}, { source: personal })

    expect((await setUp(personal)).outcome).toBe('prepared')
    expect(existsSync(join(personal, 'projects', '-repo'))).toBe(false)
    expect((await setUp()).outcome).toBe('prepared')
    expect(
      readFileSync(join(home, 'projects.orca-profile-merge', '-repo', 'chat.jsonl'), 'utf8')
    ).toBe('account chat\n')
  })

  it("drops the abandoned folder's settings when an interrupted switch goes back", async () => {
    const { work, personal, home } = fixture()
    mkdirSync(home, { recursive: true })
    writeFileSync(join(personal, 'settings.json'), JSON.stringify({ model: 'b', hooks: { x: 1 } }))
    const target = join(home, 'settings.json')
    const record = join(dirname(home), 'settings-sync.json')
    await syncClaudeProfileSettings(join(work, 'settings.json'), target, record)
    // Stop right after settings.json is written, before the digest record is.
    await expect(
      syncClaudeProfileSettings(
        join(personal, 'settings.json'),
        target,
        record,
        'normal',
        undefined,
        (write) => {
          if (write.after) {
            throw new Error('interrupted')
          }
        }
      )
    ).rejects.toThrow('interrupted')
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ model: 'b', hooks: { x: 1 } })

    await syncClaudeProfileSettings(join(work, 'settings.json'), target, record)
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ model: 'work', theme: 'dark' })
  })

  it('recovers permission rules and plugins after an interrupted switch or reverted default edit', async () => {
    const { work, personal, home } = fixture()
    mkdirSync(home, { recursive: true })
    const target = join(home, 'settings.json')
    const record = join(dirname(home), 'settings-sync.json')
    const folderA = {
      permissions: { allow: ['Read(a)'], deny: ['Read(secretA)'] },
      enabledPlugins: { 'a@m': true }
    }
    const folderB = {
      permissions: { allow: ['Bash(*)'] },
      enabledPlugins: { 'b@m': true }
    }
    const interruptAfterSettingsWrite = (write: ClaudeProfileSettingsWrite) => {
      if (write.after) {
        throw new Error('interrupted')
      }
    }

    writeFileSync(join(work, 'settings.json'), JSON.stringify(folderA))
    writeFileSync(join(personal, 'settings.json'), JSON.stringify(folderB))
    await syncClaudeProfileSettings(join(work, 'settings.json'), target, record)
    await expect(
      syncClaudeProfileSettings(
        join(personal, 'settings.json'),
        target,
        record,
        'normal',
        undefined,
        interruptAfterSettingsWrite
      )
    ).rejects.toThrow('interrupted')
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual(folderB)
    await syncClaudeProfileSettings(join(work, 'settings.json'), target, record)
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual(folderA)

    writeFileSync(join(work, 'settings.json'), JSON.stringify(folderB))
    await expect(
      syncClaudeProfileSettings(
        join(work, 'settings.json'),
        target,
        record,
        'normal',
        undefined,
        interruptAfterSettingsWrite
      )
    ).rejects.toThrow('interrupted')
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual(folderB)
    writeFileSync(join(work, 'settings.json'), JSON.stringify(folderA))
    await syncClaudeProfileSettings(join(work, 'settings.json'), target, record)
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual(folderA)

    writeFileSync(
      target,
      JSON.stringify({
        permissions: { allow: ['Read(a)', 'Read(own)'], deny: ['Read(secretA)'] },
        enabledPlugins: { 'a@m': true, 'own@m': true }
      })
    )
    await expect(
      syncClaudeProfileSettings(
        join(personal, 'settings.json'),
        target,
        record,
        'normal',
        undefined,
        interruptAfterSettingsWrite
      )
    ).rejects.toThrow('interrupted')
    await syncClaudeProfileSettings(join(work, 'settings.json'), target, record)
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({
      permissions: { allow: ['Read(own)', 'Read(a)'], deny: ['Read(secretA)'] },
      enabledPlugins: { 'own@m': true, 'a@m': true }
    })
  })

  it('drops removed allow rules and plugins after a crash before settings write on a record without entryDigests', async () => {
    const { work, home } = fixture()
    mkdirSync(home, { recursive: true })
    const target = join(home, 'settings.json')
    const record = join(dirname(home), 'settings-sync.json')
    const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
    writeFileSync(
      record,
      JSON.stringify({
        permissions: sha({ allow: ['Bash(*)'] }),
        enabledPlugins: sha({ 'b@m': true })
      })
    )
    writeFileSync(
      target,
      JSON.stringify({
        permissions: { allow: ['Bash(*)'], deny: ['Read(secretOwn)'] },
        enabledPlugins: { 'b@m': true }
      })
    )
    writeFileSync(
      join(work, 'settings.json'),
      JSON.stringify({
        permissions: { allow: ['Read(a)'] },
        enabledPlugins: { 'a@m': true }
      })
    )
    await expect(
      syncClaudeProfileSettings(
        join(work, 'settings.json'),
        target,
        record,
        'normal',
        undefined,
        (write) => {
          if (write.wroteSync && !write.after) {
            throw new Error('interrupted-before-settings')
          }
        }
      )
    ).rejects.toThrow('interrupted-before-settings')

    await syncClaudeProfileSettings(join(work, 'settings.json'), target, record)
    expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({
      permissions: { allow: ['Read(a)'], deny: ['Read(secretOwn)'] },
      enabledPlugins: { 'a@m': true }
    })
  })

  it('retires MCP servers and project trust only the old folder gave after a switch', async () => {
    const { userHome, personal, home, setUp } = fixture()
    const server = { command: 'old-mcp' }
    writeFileSync(
      join(userHome, '.claude.json'),
      JSON.stringify({
        mcpServers: { old: server },
        projects: { '/repo': { hasTrustDialogAccepted: true } }
      })
    )
    writeFileSync(
      join(personal, '.claude.json'),
      JSON.stringify({ mcpServers: { mine: { command: 'b' } } })
    )
    expect((await setUp()).outcome).toBe('prepared')
    const statePath = join(home, '.claude.json')
    const before = JSON.parse(readFileSync(statePath, 'utf8'))
    expect(before.mcpServers.old).toEqual(server)
    // A server the account added itself stays through the switch.
    before.mcpServers.own = { command: 'own' }
    writeFileSync(statePath, JSON.stringify(before))

    expect((await setUp(personal)).outcome).toBe('prepared')
    const after = JSON.parse(readFileSync(statePath, 'utf8'))
    expect(Object.keys(after.mcpServers).sort()).toEqual(['mine', 'own'])
    expect(after.projects?.['/repo']?.hasTrustDialogAccepted).toBeUndefined()
  })

  it('does not recreate a disappeared chosen folder during history setup or directory merge', async () => {
    const { userHome, home } = fixture()
    const missing = join(userHome, '.claude-gone')
    mkdirSync(home, { recursive: true })
    await expect(
      shareClaudeProfileHistory({
        profileHome: home,
        userHome,
        userConfigDir: missing,
        createDefaultHome: false
      })
    ).rejects.toThrow(`Folder not found: ${missing}`)
    expect(existsSync(missing)).toBe(false)

    // Even if the chosen root disappears after the root check, directory merge must not recreate it.
    const report = createClaudeProfileReport()
    await expect(
      mergeClaudeProfileDirectory(home, missing, 'projects', process.platform, report, false)
    ).rejects.toThrow()
    expect(existsSync(missing)).toBe(false)
  })

  it('matches Windows junction paths regardless of casing or \\\\?\\ prefix', () => {
    expect(
      sameClaudeProfilePath(
        '\\\\?\\C:\\Users\\Alice\\.claude-personal\\skills\\',
        'c:\\users\\alice\\.claude-personal\\skills',
        'win32'
      )
    ).toBe(true)
    expect(
      sameClaudeProfilePath(
        '\\\\?\\UNC\\server\\share\\.claude\\',
        '\\\\SERVER\\SHARE\\.claude',
        'win32'
      )
    ).toBe(true)
    expect(sameClaudeProfilePath('/Users/Alice/.claude', '/Users/alice/.claude', 'linux')).toBe(
      false
    )
  })

  it('refuses a missing chosen folder without creating it or the account folder', async () => {
    const { userHome, home, setUp } = fixture()
    const missing = join(userHome, '.claude-typo')
    const report = await setUp(missing)
    expect(report.outcome).toBe('refused')
    expect(existsSync(missing)).toBe(false)
    expect(existsSync(home)).toBe(false)
  })
})
