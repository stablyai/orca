import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { readRecoveryHistory } from '../../providers/accounts/account-recovery-history'
import { selectNextHostAccount } from '../../providers/accounts/next-account-resolution'
import { describeClaudeProfile } from './claude-profile-paths'
import { installClaudeProfileRouter } from './routing/claude-profile-installed-router'
import { ClaudeProfileRouter } from './routing/claude-profile-router'
import { provisionClaudeAccountProfile } from './setup/claude-profile-setup'

const fixtureWrites = vi.hoisted(
  (): { afterRename?: (source: string, destination: string) => Promise<void> } => ({})
)

vi.mock(import('node:fs/promises'), async (importOriginal) => {
  const fs = await importOriginal()
  return {
    ...fs,
    rename: async (source, destination) => {
      await fs.rename(source, destination)
      await fixtureWrites.afterRename?.(String(source), String(destination))
    }
  }
})
vi.mock('@orca/process-host', () => ({ runProcess: vi.fn() }))
vi.mock('../../codex-cli/command', () => ({ resolveClaudeCommand: () => '/unused-claude' }))
vi.mock('../../startup/shell-environment/login-shell-environment', () => ({
  resolveLoginShellEnvironment: () => Promise.resolve({})
}))
vi.mock('../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ prepareProfile: async () => {} })
}))

const NOW = 1_800_000_000_000
const ORG_OLD = '11111111-1111-4111-8111-111111111111'
const ORG_OWN = '22222222-2222-4222-8222-222222222222'
const FIXTURE_CREDENTIAL = JSON.stringify({ claudeAiOauth: { accessToken: 'fixture-only' } })

const roots: string[] = []
const setups: Promise<unknown>[] = []
afterEach(async () => {
  installClaudeProfileRouter(undefined)
  await Promise.allSettled(setups.splice(0))
  delete fixtureWrites.afterRename
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }))
})

const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')
const state = (email: string, organizationUuid: string) =>
  JSON.stringify({ oauthAccount: { emailAddress: email, organizationUuid } })

function host(
  oldId = 'old',
  installHooks: Parameters<typeof provisionClaudeAccountProfile>[0]['installHooks'] = null
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-adopt-profile-')))
  roots.push(root)
  const userHome = join(root, 'personal')
  const dataRoot = join(userHome, '.config', 'orca')
  const shared = join(userHome, '.claude', 'projects')
  mkdirSync(join(shared, '-work-repo'), { recursive: true })
  writeFileSync(join(shared, '-work-repo', 'own-chat.jsonl'), '{"own":1}\n')
  const older = join(dataRoot, 'claude-accounts', oldId, 'auth')
  mkdirSync(join(older, 'projects', '-work-repo'), { recursive: true })
  mkdirSync(join(older, 'sessions'), { recursive: true })
  writeFileSync(join(older, '.credentials.json'), FIXTURE_CREDENTIAL, { mode: 0o600 })
  writeFileSync(join(older, '.claude.json'), state(`${oldId}@example.test`, ORG_OLD))
  writeFileSync(join(older, 'settings.json'), '{"model":"older-folder-model","hooks":{}}')
  writeFileSync(join(older, 'sessions', '4242.json'), '{"pid":4242}')
  writeFileSync(join(older, 'projects', '-work-repo', 'old-chat.jsonl'), '{"old":1}\n')
  const account = (id: string, organizationUuid: string): ClaudeManagedAccount => ({
    id,
    email: `${id}@example.test`,
    organizationUuid,
    authMethod: 'subscription-oauth',
    managedAuthPath: id === oldId ? older : '',
    createdAt: NOW,
    updatedAt: NOW,
    lastAuthenticatedAt: NOW
  })
  const settings = getDefaultSettings(root)
  settings.claudeManagedAccounts = [account('own', ORG_OWN), account(oldId, ORG_OLD)]
  settings.providerAccountOrder = { claude: ['own', oldId] }
  settings.activeClaudeManagedAccountId = 'own'
  settings.agentStatusHooksEnabled = false
  const router = new ClaudeProfileRouter({
    getSettings: () => settings,
    dataRoot,
    userHome,
    env: {},
    runSetup: (job) => {
      const pending = provisionClaudeAccountProfile({
        dataRoot: job.dataRoot,
        profile: job.profile,
        userHome: job.userHome,
        userConfigDir: job.userConfigDir,
        installHooks: job.hooks ? installHooks : null
      })
      setups.push(pending)
      return pending
    }
  })
  installClaudeProfileRouter(router)
  const newer = join(dataRoot, 'claude-profiles', oldId, 'home')
  const own = join(dataRoot, 'claude-profiles', 'own', 'home')
  mkdirSync(own, { recursive: true })
  writeFileSync(join(own, '.credentials.json'), FIXTURE_CREDENTIAL, { mode: 0o600 })
  writeFileSync(join(own, '.claude.json'), state('own@example.test', ORG_OWN))
  return { root, userHome, dataRoot, shared, older, newer, own, settings, router }
}

function nextAccount(h: ReturnType<typeof host>, fromId: string, recordHome: string) {
  return selectNextHostAccount({
    provider: 'claude',
    settings: h.settings,
    observations: undefined,
    cooldowns: undefined,
    launchEnv: {},
    activeAccount: { id: fromId, home: h.router.accountHome(fromId) },
    affectedChats: [
      {
        record: agentSessionRecordFixture({
          sessionId: `chat-on-${fromId}`,
          accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: recordHome }
        }),
        transcriptPath: join(h.shared, '-work-repo', 'own-chat.jsonl')
      }
    ],
    now: NOW
  })
}

describe('adopting a saved legacy Claude profile', () => {
  it('sets the older folder up where it is: same path, same credential, switch candidate', async () => {
    const h = host()
    const credentialBefore = sha(join(h.older, '.credentials.json'))
    await h.router.publish()
    expect(realpathSync(join(h.older, 'projects'))).toBe(realpathSync(h.shared))
    await expect(h.router.prepareAccount('own')).resolves.toBe(h.own)
    await expect(h.router.prepareAccount('old')).resolves.toBe(h.older)
    expect(h.router.accountHome('old')).toBe(h.older)
    expect(sha(join(h.older, '.credentials.json'))).toBe(credentialBefore)
    expect(lstatSync(join(h.older, 'projects')).isSymbolicLink()).toBe(true)
    expect(readFileSync(join(h.shared, '-work-repo', 'old-chat.jsonl'), 'utf8')).toBe('{"old":1}\n')
    expect(existsSync(join(h.dataRoot, 'claude-profiles', 'old'))).toBe(false)
    await expect(nextAccount(h, 'own', h.own)).resolves.toMatchObject({ id: 'old' })
    // A chat founded on that login before: its record names the same path, still there.
    const founded = [
      {
        record: agentSessionRecordFixture({
          sessionId: 'founded-before',
          accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: h.older }
        }),
        transcriptPath: join(h.shared, '-work-repo', 'old-chat.jsonl')
      }
    ]
    await expect(readRecoveryHistory('claude', founded)).resolves.toEqual({
      projects: realpathSync(h.shared)
    })
    await expect(nextAccount(h, 'old', h.older)).resolves.toMatchObject({ id: 'own' })
  })

  it.skipIf(process.platform === 'darwin').each(['first-legacy', 'second-legacy'])(
    'sets aside an unsigned newer profile for %s',
    async (id) => {
      const h = host(id)
      const profile = describeClaudeProfile(h.dataRoot, id, {
        executionHostId: 'local',
        runtime: 'host'
      })
      const made = await provisionClaudeAccountProfile({
        dataRoot: h.dataRoot,
        profile,
        userHome: h.userHome,
        installHooks: null
      })
      expect(made.outcome).toBe('prepared')
      if (id === 'second-legacy') {
        writeFileSync(join(h.newer, '.claude.json'), '{"numStartups":1}\n')
      }
      writeFileSync(join(h.newer, 'fixture-preserved.txt'), 'original bytes')
      const inode = lstatSync(h.newer).ino
      const credentialBefore = sha(join(h.older, '.credentials.json'))
      h.settings.activeClaudeManagedAccountId = id
      writeFileSync(h.router.pointerPath, h.newer)
      let sawArchive = false
      fixtureWrites.afterRename = async (source) => {
        if (source === join(h.dataRoot, 'claude-profiles', id)) {
          expect(readFileSync(h.router.pointerPath, 'utf8')).toBe('pending')
          sawArchive = true
        }
      }
      await h.router.publish()
      expect(sawArchive).toBe(true)
      expect(readFileSync(h.router.pointerPath, 'utf8')).toBe(h.older)
      await expect(h.router.prepareAccount(id)).resolves.toBe(h.older)
      expect(h.router.accountHome(id)).toBe(h.older)
      expect(sha(join(h.older, '.credentials.json'))).toBe(credentialBefore)
      expect(lstatSync(join(h.older, 'projects')).isSymbolicLink()).toBe(true)
      const root = join(h.dataRoot, 'claude-profiles')
      expect(existsSync(join(root, id))).toBe(false)
      const archives = readdirSync(root).filter((name) => name.startsWith(`.${id}.unsigned-`))
      expect(archives).toHaveLength(1)
      expect(archives[0]).toMatch(/\.unsigned-\d{4}-\d{2}-\d{2}T/)
      const archivedProfile = join(root, archives[0]!, 'profile')
      const archivedHome = join(archivedProfile, 'home')
      expect(readFileSync(join(archivedProfile, 'profile.json'), 'utf8')).toContain(id)
      expect(lstatSync(archivedHome).ino).toBe(inode)
      expect(readFileSync(join(archivedHome, 'fixture-preserved.txt'), 'utf8')).toBe(
        'original bytes'
      )
      expect(await h.router.accountHomesAsync()).not.toContain(archivedHome)
      h.settings.activeClaudeManagedAccountId = 'own'
      await h.router.prepareAccount('own')
      await expect(nextAccount(h, 'own', h.own)).resolves.toMatchObject({ id })
      await h.router.publish()
      expect(readdirSync(root).filter((name) => name.startsWith(`.${id}.unsigned-`))).toEqual(
        archives
      )
    }
  )

  it('does not make launch wait for an unrelated prepared legacy profile refresh', async () => {
    const h = host()
    const report = await provisionClaudeAccountProfile({
      dataRoot: h.dataRoot,
      profile: describeClaudeProfile(
        h.dataRoot,
        'old',
        { executionHostId: 'local', runtime: 'host' },
        'legacy'
      ),
      userHome: h.userHome,
      installHooks: null
    })
    expect(report.outcome).toBe('prepared')
    const refresh = Promise.withResolvers<typeof report>()
    const router = new ClaudeProfileRouter({
      getSettings: () => h.settings,
      dataRoot: h.dataRoot,
      userHome: h.userHome,
      env: {},
      runSetup: (job) =>
        job.profile.accountId === 'old'
          ? refresh.promise
          : provisionClaudeAccountProfile({ ...job, installHooks: null })
    })
    try {
      expect((await router.prepareLaunch()).configDir).toBe(h.own)
    } finally {
      refresh.resolve(report)
    }
  })

  it('waits for projects repair even when the legacy setup marker exists', async () => {
    const h = host()
    const profile = describeClaudeProfile(
      h.dataRoot,
      'old',
      { executionHostId: 'local', runtime: 'host' },
      'legacy'
    )
    await provisionClaudeAccountProfile({
      dataRoot: h.dataRoot,
      profile,
      userHome: h.userHome,
      installHooks: null
    })
    const projects = join(h.older, 'projects')
    rmSync(projects)
    mkdirSync(projects)
    await h.router.prepareLegacyProfiles()
    expect(realpathSync(projects)).toBe(realpathSync(h.shared))
  })

  it.skipIf(process.platform === 'darwin')(
    'retries failed pointer publication without repeating adoption',
    async () => {
      const h = host()
      mkdirSync(h.newer, { recursive: true })
      h.settings.activeClaudeManagedAccountId = 'old'
      mkdirSync(h.router.pointerPath)
      await expect(h.router.publish()).rejects.toThrow()
      expect(existsSync(h.newer)).toBe(true)
      rmSync(h.router.pointerPath, { recursive: true })
      fixtureWrites.afterRename = async (source) => {
        if (source === join(h.dataRoot, 'claude-profiles', 'old')) {
          rmSync(h.router.pointerPath)
          mkdirSync(h.router.pointerPath)
        }
      }
      await expect(h.router.publish()).rejects.toThrow()
      expect(existsSync(h.newer)).toBe(false)
      rmSync(h.router.pointerPath, { recursive: true })
      await h.router.publish()
      expect(readFileSync(h.router.pointerPath, 'utf8')).toBe(h.older)
      expect(
        readdirSync(join(h.dataRoot, 'claude-profiles')).filter((name) =>
          name.startsWith('.old.unsigned-')
        )
      ).toHaveLength(1)
    }
  )

  it.each([
    ['.claude.json', state('old@example.test', ORG_OLD)],
    ['.credentials.json', FIXTURE_CREDENTIAL],
    ['.claude.json', 'unreadable JSON']
  ])('keeps the newer directory when %s might hold a login', async (file, bytes) => {
    const h = host()
    mkdirSync(h.newer, { recursive: true })
    writeFileSync(join(h.newer, file), bytes)
    await h.router.publish()
    expect(h.router.accountHome('old')).toBe(h.newer)
    expect(readFileSync(join(h.newer, file), 'utf8')).toBe(bytes)
    expect(lstatSync(join(h.older, 'projects')).isDirectory()).toBe(true)
  })

  it('preserves legacy settings and scripts during adoption and refresh', async () => {
    const installHooks = ({ configDir }: { configDir: string }) => {
      const configPath = join(configDir, 'settings.json')
      writeFileSync(configPath, '{"hooks":{}}\n')
      return {
        agent: 'claude',
        state: 'installed',
        configPath,
        managedHooksPresent: true,
        detail: null
      } as const
    }
    const h = host('old', installHooks)
    h.settings.agentStatusHooksEnabled = true
    h.settings.activeClaudeManagedAccountId = 'old'
    const path = join(h.older, 'settings.json')
    const settings = Buffer.from(
      '{\r\n\t"model" : "fixture model", "hooks" : {}, "unicode" : "å"\r\n}\r\n'
    )
    const defaultSettings = join(h.userHome, '.claude', 'settings.json')
    writeFileSync(path, settings, { mode: 0o600 })
    const localSettings = join(h.older, 'settings.local.json')
    const hookScript = join(h.older, 'existing-hook.sh')
    writeFileSync(localSettings, '{"env":{"PROFILE":"legacy"}}\n')
    writeFileSync(hookScript, 'printf legacy\n')
    writeFileSync(join(h.userHome, '.claude', 'settings.local.json'), '{}\n')
    writeFileSync(join(h.userHome, '.claude', 'existing-hook.sh'), 'printf default\n')
    expect(existsSync(defaultSettings)).toBe(false)

    await h.router.publish()
    expect((await h.router.prepareLaunch()).configDir).toBe(h.older)
    expect(readFileSync(path)).toEqual(settings)
    expect(existsSync(defaultSettings)).toBe(false)
    expect(readFileSync(localSettings, 'utf8')).toBe('{"env":{"PROFILE":"legacy"}}\n')
    expect(readFileSync(hookScript, 'utf8')).toBe('printf legacy\n')

    // A later hook sync owns the contents it writes at this same path.
    const synced = Buffer.from(settings.toString().replace('"hooks" : {}', '"hooks" : {"Stop":[]}'))
    writeFileSync(path, synced)
    await expect(h.router.prepareAccount('old')).resolves.toBe(h.older)
    expect(readFileSync(path)).toEqual(synced)
  })

  it('retains a transcript writer through the projects move and reopens it at the original path', async () => {
    const h = host()
    h.settings.activeClaudeManagedAccountId = 'old'
    const projects = join(h.older, 'projects')
    const transcript = join('-work-repo', 'old-chat.jsonl')
    const original = join(projects, transcript)
    const shared = join(h.shared, transcript)
    const writer = await open(original, 'a')
    try {
      const before = await writer.stat()
      await writer.appendFile('{"before":1}\n')
      let appendedDuringMove = false
      fixtureWrites.afterRename = async (source, destination) => {
        if (source !== projects) {
          return
        }
        expect(existsSync(projects)).toBe(false)
        await writer.appendFile('{"during":1}\n')
        expect(readFileSync(join(destination, transcript), 'utf8')).toContain('{"during":1}')
        appendedDuringMove = true
      }

      await h.router.publish()
      await expect(h.router.prepareAccount('old')).resolves.toBe(h.older)
      expect(appendedDuringMove).toBe(true)
      await writer.appendFile('{"after":1}\n')
      const reopened = await open(original, 'a')
      try {
        await reopened.appendFile('{"reopened":1}\n')
      } finally {
        await reopened.close()
      }
      expect(lstatSync(shared)).toMatchObject({ dev: before.dev, ino: before.ino })
      expect(realpathSync(original)).toBe(realpathSync(shared))
      expect(readFileSync(shared, 'utf8')).toBe(
        '{"old":1}\n{"before":1}\n{"during":1}\n{"after":1}\n{"reopened":1}\n'
      )
    } finally {
      await writer.close()
    }
  })
})
