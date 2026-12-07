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

const NOW = 1_800_000_000_000
let root: string
let settings: ReturnType<typeof getDefaultSettings>
let router: ClaudeProfileRouter

/** Saved accounts `work` and `personal`; the host selects `personal`. Only `signedIn` have a login. */
async function setUp(signedIn: readonly string[]): Promise<void> {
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
    env: {},
    refreshWaitMs: 1,
    // A prepared folder only refreshes in the background; the refresh never needs to finish here.
    runSetup: () => new Promise<never>(() => {})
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
  await rm(root, { recursive: true, force: true })
})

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
