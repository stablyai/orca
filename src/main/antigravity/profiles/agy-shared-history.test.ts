import * as fs from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import * as gate from '../../../shared/shell/launch/agents/agy-shell-function'
import * as roots from '../../orca-profiles/profile-storage-paths'
import { acpLaunchHome } from '../../acp/launch/acp-launch-home-before-first-turn'
import { acpLaunchSpecForAccount } from '../../acp/launch/acp-launch-command'
import {
  prepareAcpLaunch,
  currentAcpLaunchAccount
} from '../../acp/launch/acp-structured-launch-preparation'
import type { AcpStructuredLaunch } from '../../acp/launch/acp-structured-launch-resolution'
import {
  sharedLaunchAccountKey,
  launchAccountTarget
} from '../../acp/session/start/acp-restart-account'
import * as capabilities from './agy-isolation-capability'
import { ANTIGRAVITY_LAUNCH_SPEC as spec } from '../antigravity-acp-launch-spec'
import { antigravitySessionSlotDir } from '../antigravity-session-store'
import { credential } from '../native-account-test-fixtures'
import { ensureAntigravityProfileDir } from './antigravity-profile-paths'
import { profileAccounts } from './antigravity-profile-accounts'
import { resolveAgyProfileLaunch, sharedAgyHistory } from './agy-profile-launch'
let data: string, home: string, profile: string
const token = 'antigravity-oauth-token'
const business = { method: 'oauth-business', gcpProject: 'project', gcpLocation: 'global' } as const
beforeEach(async () => {
  data = await fs.mkdtemp(join(tmpdir(), 'agy-shared-'))
  home = join(data, 'home')
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  vi.stubEnv('AGY_CLI_FORCE_FILE_TOKEN_STORAGE', '1')
  vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(true)
  vi.spyOn(capabilities, 'probeAgyIsolationCapability').mockResolvedValue({
    status: 'supported',
    binaryPath: await fs.realpath(process.execPath),
    version: '1.5.30',
    supportsUnified: true
  })
  vi.spyOn(roots, 'getProfileUserDataPath').mockReturnValue(data)
  await fs.mkdir(sharedAgyHistory(), { recursive: true })
  await fs.writeFile(join(sharedAgyHistory(), token), credential('computer'), { mode: 0o600 })
  const { profileDir, appDataDir } = await ensureAntigravityProfileDir(data, 'b')
  profile = profileDir
  await fs.writeFile(join(appDataDir, token), credential('b'), { mode: 0o600 })
  await profileAccounts().edit(() => ({
    accounts: [
      {
        id: 'b',
        subject: 'b',
        email: null,
        authMethod: 'consumer',
        createdAt: 1,
        updatedAt: 1,
        needsReauth: false
      }
    ],
    selectedAccountId: null
  }))
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await fs.rm(data, { recursive: true, force: true })
})
it.each(['oauth-personal', 'oauth-business'] as const)(
  'keeps the computer identity when a pick races %s startup',
  async (method) => {
    const antigravityChatAuth = { ...business, method }
    const accountHome = { variable: 'GEMINI_HOME', path: join(data, 'antigravity-agy-chat') }
    const resolved = await acpLaunchHome(spec, accountHome, {
      dataDirectory: data,
      resolveCommandSettings: () => ({ antigravityChatAuth })
    })
    expect(resolved).toEqual(accountHome)
    const bound = acpLaunchSpecForAccount(spec, resolved)
    await profileAccounts().select('b')
    expect(bound.launchAccount?.current()).toBe('b')
    const env = bound.account.environment(accountHome, { HOME: home, USERPROFILE: home })
    const launch: AcpStructuredLaunch = {
      spec: bound,
      command: '/fixture/agy',
      prefixArgs: [],
      cwd: data,
      env,
      envToDelete: [],
      fullAccess: false,
      args: bound.args({ fullAccess: false, pluginDirs: [] }),
      sessionId: 'chat',
      dataDirectory: data,
      accountHome,
      antigravityChatAuth,
      resume: null
    }
    const ready = await currentAcpLaunchAccount(
      await prepareAcpLaunch(
        async () => launch,
        () => {}
      ),
      () => {}
    )
    expect(await fs.readFile(join(antigravitySessionSlotDir(data, 'chat'), token), 'utf8')).toBe(
      credential('computer')
    )
    expect(sharedLaunchAccountKey(ready)).toBe('')
    expect(launchAccountTarget(ready)).toBe('')
  }
)
it('lists Business models with the chat project and leaves account settings alone', async () => {
  const bound = acpLaunchSpecForAccount(spec, { variable: 'GEMINI_HOME', path: profile })
  const listing = bound.modelDiscovery
  if (listing?.kind !== 'session') {
    throw new Error('Missing session discovery')
  }
  const folder = await listing.createSessionFolder!(data)
  const args = await listing.argsInSessionFolder!(
    folder.path,
    ['acp'],
    { HOME: home },
    { antigravityChatAuth: business }
  )
  const target = join(
    args[args.indexOf('--gemini-dir') + 1],
    args[args.indexOf('--app-data-dir') + 1]
  )
  expect(JSON.parse(await fs.readFile(join(target, 'settings.json'), 'utf8'))).toEqual({
    auth: { type: 'oauth-business' },
    gcp: { project: 'project', location: 'global' }
  })
  await expect(fs.stat(join(profile, 'antigravity-cli/settings.json'))).rejects.toMatchObject({
    code: 'ENOENT'
  })
  await folder.remove()
})
it.skipIf(process.platform === 'win32')(
  'shares terminal history without replacing a private file',
  async () => {
    const app = join(profile, 'antigravity-cli')
    const launch = () =>
      resolveAgyProfileLaunch(data, 'id:b', [], { HOME: home, ORCA_AGY_LAUNCHER: process.execPath })
    const history = join(app, 'history.jsonl')
    const summaries = join(app, 'conversation_summaries.db')
    await fs.writeFile(summaries, 'private')
    await Promise.all([launch(), launch()])
    await fs.writeFile(history, 'shared')
    expect(await fs.readFile(join(sharedAgyHistory(), 'history.jsonl'), 'utf8')).toBe('shared')
    expect(await fs.readFile(summaries, 'utf8')).toBe('private')
    await fs.unlink(summaries)
    await fs.unlink(history)
    const old = join(data, 'old.db')
    await fs.writeFile(old, 'keep')
    await fs.symlink(join(data, 'missing'), history)
    await fs.symlink(old, summaries)
    await launch()
    expect(await fs.readFile(history, 'utf8')).toBe('shared')
    expect(await fs.readFile(old, 'utf8')).toBe('keep')
    await fs.writeFile(summaries, 'new')
    for (const name of [
      'conversations',
      'brain',
      'annotations',
      'presence',
      'conversation_summaries.db'
    ]) {
      expect(await fs.realpath(join(app, name))).toBe(
        await fs.realpath(join(sharedAgyHistory(), name))
      )
    }
  }
)
it('publishes a terminal copy through the shared store directory links', async () => {
  const { stageAntigravitySessionMigration } = await import('../antigravity-session-migration')
  const src = join(data, 'copy')
  for (const name of ['conversations', 'brain']) {
    await fs.mkdir(join(src, name), { recursive: true })
    await fs.mkdir(join(data, name))
    await fs.symlink(join(data, name), join(sharedAgyHistory(), name), 'junction')
  }
  await fs.writeFile(join(src, 'conversations/new.db'), 'new')
  await stageAntigravitySessionMigration(
    src,
    sharedAgyHistory(),
    'new',
    false,
    process.platform,
    undefined,
    []
  )
  expect(await fs.readFile(join(data, 'conversations/new.db'), 'utf8')).toBe('new')
})
