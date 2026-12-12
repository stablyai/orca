import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV
} from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import { claudeStateFile } from '../../sign-in/claude-account-folder'
import { ClaudeProfileRouter } from './claude-profile-router'
import { claudeRoutedHomeAsync } from './claude-profile-routed-home'
import { preparePinnedClaudeLaunch } from './claude-profile-pinned-launch'
import { installClaudeProfileRouter } from './claude-profile-installed-router'
import {
  pinnedLaunchEnvToDelete,
  prepareClaudeLaunchAccount
} from '../../../claude/structured/launch/claude-launch-account'
import { claudeAccountPinFor, installClaudeAccountPins } from './claude-account-pins'
import { assertClaudeLaunchAccountUsable } from '../../../agent-launch/agent-launch-claude-account'

const NOW = 1_800_000_000_000
let root: string
let settings: ReturnType<typeof getDefaultSettings>
let router: ClaudeProfileRouter

/** Saved accounts `work` and `personal`; the host selects `personal`. Only `signedIn` have a login. */
async function setUp(
  signedIn: readonly string[],
  refresh: 'hangs' | 'fails' | 'signsOutWork' = 'hangs',
  env: NodeJS.ProcessEnv = {}
): Promise<void> {
  settings = getDefaultSettings(root)
  settings.claudeManagedAccounts = ['work', 'personal'].map((id) => ({
    id,
    email: `${id}@example.test`,
    authMethod: 'subscription-oauth',
    managedAuthPath: '',
    createdAt: NOW,
    lastAuthenticatedAt: NOW,
    updatedAt: NOW
  }))
  settings.activeClaudeManagedAccountId = 'personal'
  router = new ClaudeProfileRouter({
    getSettings: () => settings,
    dataRoot: root,
    userHome: root,
    env,
    refreshWaitMs: 1,
    // A prepared folder only refreshes in the background; the refresh never needs to finish here.
    runSetup: async () => {
      if (refresh === 'hangs') {
        return new Promise<never>(() => {})
      }
      if (refresh === 'signsOutWork') {
        await rm(claudeStateFile(router.accountHome('work'), root))
      }
      throw new Error('refresh is not under test')
    }
  })
  for (const id of ['work', 'personal']) {
    const home = router.accountHome(id)
    await mkdir(home, { recursive: true })
    await writeFile(join(dirname(home), 'profile.json'), '{}')
    if (signedIn.includes(id)) {
      await writeFile(
        claudeStateFile(home, root),
        JSON.stringify({ oauthAccount: { emailAddress: `${id}@example.test` } })
      )
    }
  }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-claude-pin-'))
})

afterEach(async () => {
  installClaudeProfileRouter(undefined)
  installClaudeAccountPins(undefined)
  await rm(root, { recursive: true, force: true })
})

const BOT_HOME = { workspaceId: 'bot-home', wslDistro: null }
const OTHER_HOME = { workspaceId: 'other', wslDistro: null }

/** The account a launch runs on: its pin when there is one, else the host selection. */
async function launchAccount(
  location: { workspaceId: string; wslDistro: string | null },
  sessionId: string
): Promise<string> {
  const pin = claudeAccountPinFor(location, sessionId)
  const prepared = pin
    ? await preparePinnedClaudeLaunch(router, pin, 1)
    : await router.prepareLaunch()
  return prepared.provenance
}

it("runs a pinned launch on the bot's account, not the host selection, and drops the selection pointer", async () => {
  await setUp(['work', 'personal'])
  const pinned = await preparePinnedClaudeLaunch(router, 'work', 1)
  expect(pinned.provenance).toBe('profile:work')
  expect(pinned.configDir).toBe(router.accountHome('work'))
  expect(pinned.envPatch.CLAUDE_CONFIG_DIR).toBe(router.accountHome('work'))
  expect(pinned.envPatch[CLAUDE_INJECTED_CONFIG_DIR_ENV]).toBe(router.accountHome('work'))
  expect(pinned.envPatch[CLAUDE_PROFILE_POINTER_ENV]).toBeUndefined()
  await expect(claudeRoutedHomeAsync(router, 'checked', 'work')).resolves.toBe(
    router.accountHome('work')
  )
})

it('follows the host selection when no account is pinned', async () => {
  await setUp(['work', 'personal'])
  const unpinned = await router.prepareLaunch()
  expect(unpinned.provenance).toBe('profile:personal')
  expect(unpinned.envPatch.CLAUDE_CONFIG_DIR).toBe(router.accountHome('personal'))
  expect(unpinned.envPatch[CLAUDE_PROFILE_POINTER_ENV]).toBe(router.pointerPath)
  await expect(claudeRoutedHomeAsync(router, 'checked', null)).resolves.toBe(
    router.accountHome('personal')
  )
})

it('refuses a signed-out or removed pinned account instead of falling back to the selection', async () => {
  await setUp(['personal'])
  const refused = { reason: 'claudeBotAccountUnavailable' }
  await expect(preparePinnedClaudeLaunch(router, 'work', 1)).rejects.toMatchObject(refused)
  await expect(claudeRoutedHomeAsync(router, 'checked', 'work')).rejects.toMatchObject(refused)
  // An account comparison still names the pinned folder, never the selected one.
  await expect(claudeRoutedHomeAsync(router, 'identity', 'work')).resolves.toBe(
    router.accountHome('work')
  )

  settings.claudeManagedAccounts = settings.claudeManagedAccounts.filter(
    (account) => account.id !== 'work'
  )
  await expect(preparePinnedClaudeLaunch(router, 'work', 1)).rejects.toMatchObject(refused)
  await expect(claudeRoutedHomeAsync(router, 'checked', 'work')).rejects.toMatchObject(refused)
})

it("drops a selection pointer the chat's launch env inherited, so nested claude stays on the pin", async () => {
  // A failed refresh returns at once, so the launch does not wait out its refresh window.
  await setUp(['work', 'personal'], 'fails')
  const env: Record<string, string> = { [CLAUDE_PROFILE_POINTER_ENV]: router.pointerPath }
  const recipe = await prepareClaudeLaunchAccount(router, env, '', false, 'work')
  expect(recipe).toMatchObject({
    route: 'managed',
    accountId: 'work',
    home: router.accountHome('work')
  })
  expect(env[CLAUDE_PROFILE_POINTER_ENV]).toBeUndefined()
  expect(env.CLAUDE_CONFIG_DIR).toBe(router.accountHome('work'))
})

it('runs a pinned account covered by System default there, not in a folder the env still names', async () => {
  // work has no login of its own; System default is signed in as work.
  await setUp(['personal'], 'fails')
  const systemHome = router.systemDefaultHome()
  const systemLogin = claudeStateFile(router.userConfigDir(), root)
  await mkdir(dirname(systemLogin), { recursive: true })
  await writeFile(
    systemLogin,
    JSON.stringify({ oauthAccount: { emailAddress: 'work@example.test' } })
  )
  installClaudeProfileRouter(router)
  // An earlier launch of this chat left personal's folder in its env.
  const env: Record<string, string> = { CLAUDE_CONFIG_DIR: router.accountHome('personal') }
  const recipe = await prepareClaudeLaunchAccount(router, env, '', false, 'work')
  expect(recipe.home).toBe(systemHome)
  // System default here has no configured folder, so plan reads and the child use the default.
  expect(recipe).toMatchObject({ route: 'system', configDir: null })
  expect(env.CLAUDE_CONFIG_DIR).toBeUndefined()
})

it("sets System default's configured folder as the user spelled it for a pinned launch it covers", async () => {
  // Keychain lookups compare the folder literally, so the pin must not normalize it.
  const spelled = `${join(root, 'system')}/`
  await setUp(['personal'], 'fails', { CLAUDE_CONFIG_DIR: spelled })
  const systemLogin = claudeStateFile(router.userConfigDir(), root)
  await mkdir(dirname(systemLogin), { recursive: true })
  await writeFile(
    systemLogin,
    JSON.stringify({ oauthAccount: { emailAddress: 'work@example.test' } })
  )
  installClaudeProfileRouter(router)
  for (const carried of [router.accountHome('personal'), join(root, 'system')]) {
    // Another account's folder, or the same folder spelled another way.
    const env: Record<string, string> = { CLAUDE_CONFIG_DIR: carried }
    const recipe = await prepareClaudeLaunchAccount(router, env, '', false, 'work')
    expect(recipe).toMatchObject({ route: 'system', configDir: spelled })
    expect(env.CLAUDE_CONFIG_DIR).toBe(spelled)
  }
})

it('refuses a pinned launch whose login goes while its folder refreshes', async () => {
  await setUp(['work', 'personal'], 'signsOutWork')
  // The wait ends when the refresh settles, which is after it signed work out; it never runs
  // into its deadline, so the order does not depend on how fast the file removal is.
  await expect(preparePinnedClaudeLaunch(router, 'work', 60_000)).rejects.toMatchObject({
    reason: 'claudeBotAccountUnavailable'
  })
})

// An identity read (the account chip's) must name the same home the checked launch will use.
it.each(['checked', 'identity'] as const)(
  "waits for the login shell before judging a pin that System default's folder covers (%s)",
  async (availability) => {
    const workHome = join(root, 'work-home')
    const shellConfigDir = join(root, 'shell-claude')
    await mkdir(workHome, { recursive: true })
    const systemLogin = claudeStateFile(shellConfigDir, root)
    await mkdir(dirname(systemLogin), { recursive: true })
    await writeFile(systemLogin, JSON.stringify({ oauthAccount: { emailAddress: 'work@x.test' } }))
    let shellResolved = false
    let resolveShell = (): void => {}
    const envReady = new Promise<void>((done) => {
      resolveShell = () => {
        shellResolved = true
        done()
      }
    })
    // Only the login shell names the folder System default is signed in to.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub carries every router member claudeRoutedHomeAsync reads.
    const stub = {
      selectedProfile: () => null,
      describe: (accountId: string) => ({
        version: 1 as const,
        accountId,
        target: { executionHostId: 'local', runtime: 'host' as const },
        home: workHome
      }),
      accountHome: () => workHome,
      savedAccount: () => ({ id: 'work', email: 'work@x.test' }),
      userConfigDir: () => (shellResolved ? shellConfigDir : undefined),
      userHome: root,
      envReady
    } as unknown as Parameters<typeof claudeRoutedHomeAsync>[0]
    const read = claudeRoutedHomeAsync(stub, availability, 'work')
    // The shell resolves after the read has checked the pinned folder's own login.
    setTimeout(resolveShell, 50)
    await expect(read).resolves.toBeNull()
  }
)

it("deletes the inherited selection pointer from a pinned launch's child only", () => {
  expect(pinnedLaunchEnvToDelete('work')).toEqual([CLAUDE_PROFILE_POINTER_ENV])
  expect(pinnedLaunchEnvToDelete(null)).toEqual([])
})

it('runs a launch on its --account, ahead of the bot pin, ahead of the host selection', async () => {
  await setUp(['work', 'personal'])
  // `--account` names work, the bot is pinned to personal and the host selects personal.
  installClaudeAccountPins({
    bot: (workspaceId) => (workspaceId === 'bot-home' ? 'personal' : null),
    launch: (sessionId) => (sessionId === 'flagged' ? 'work' : null)
  })
  expect(claudeAccountPinFor(BOT_HOME, 'flagged')).toBe('work')
  await expect(launchAccount(BOT_HOME, 'flagged')).resolves.toBe('profile:work')
  // With the host now selecting work, the bot's pin still wins for its unflagged chat.
  settings.activeClaudeManagedAccountId = 'work'
  expect(claudeAccountPinFor(BOT_HOME, 'plain')).toBe('personal')
  await expect(launchAccount(BOT_HOME, 'plain')).resolves.toBe('profile:personal')
  // Outside any bot, a flagged chat keeps its account and a plain one follows the selection.
  settings.activeClaudeManagedAccountId = 'personal'
  await expect(launchAccount(OTHER_HOME, 'flagged')).resolves.toBe('profile:work')
  expect(claudeAccountPinFor(OTHER_HOME, 'plain')).toBeNull()
  await expect(launchAccount(OTHER_HOME, 'plain')).resolves.toBe('profile:personal')
})

it('leaves every launch on the host selection when nothing was chosen', async () => {
  await setUp(['work', 'personal'])
  installClaudeAccountPins({ bot: () => null, launch: () => null })
  expect(claudeAccountPinFor(OTHER_HOME, 'plain')).toBeNull()
  await expect(launchAccount(OTHER_HOME, 'plain')).resolves.toBe('profile:personal')
})

it('refuses --account for an unknown or signed-out account, never another one', async () => {
  await setUp(['personal'])
  await expect(assertClaudeLaunchAccountUsable('personal', router)).resolves.toBeUndefined()
  await expect(assertClaudeLaunchAccountUsable('work', router)).rejects.toMatchObject({
    code: 'invalid_argument',
    message: expect.stringContaining('signed out')
  })
  await expect(assertClaudeLaunchAccountUsable('missing-account', router)).rejects.toMatchObject({
    code: 'invalid_argument',
    message: expect.stringContaining('No saved Claude account')
  })
})
