import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { claudeStateFile } from '../../sign-in/claude-account-folder'
import { ClaudeProfileRouter } from './claude-profile-router'
import { preparePinnedClaudeLaunch } from './claude-profile-pinned-launch'

const NOW = 1_800_000_000_000
let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-claude-removal-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

/** One signed-in saved account `work`, selected on the host; `prepared` adds its setup marker. */
async function routerFor(prepared: boolean, setupGate?: Promise<void>, refreshWaitMs = 1) {
  const settings = getDefaultSettings(root)
  settings.claudeManagedAccounts = [
    {
      id: 'work',
      email: 'work@example.test',
      authMethod: 'subscription-oauth',
      managedAuthPath: '',
      createdAt: NOW,
      lastAuthenticatedAt: NOW,
      updatedAt: NOW
    }
  ]
  settings.activeClaudeManagedAccountId = 'work'
  const runSetup = vi.fn(async () => {
    await setupGate
    // Setup recreates the folder it was given.
    await mkdir(router.accountHome('work'), { recursive: true })
    return { outcome: 'prepared' as const, surfaces: {}, warnings: [] }
  })
  const router = new ClaudeProfileRouter({
    getSettings: () => settings,
    dataRoot: root,
    userHome: root,
    env: {},
    refreshWaitMs,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the router reads only outcome, surfaces and warnings
    runSetup: runSetup as unknown as ConstructorParameters<
      typeof ClaudeProfileRouter
    >[0]['runSetup']
  })
  const home = router.accountHome('work')
  await mkdir(home, { recursive: true })
  await writeFile(
    claudeStateFile(home, root),
    JSON.stringify({ oauthAccount: { emailAddress: 'work@example.test' } })
  )
  if (prepared) {
    await writeFile(join(dirname(home), 'profile.json'), '{}')
  }
  return { router, runSetup, home }
}

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false
  )

it.each([
  ['initial setup', false],
  ['refresh', true]
])(
  'refuses a launch and deletes the folder when removal starts during the %s',
  async (_name, prepared) => {
    const { router, home } = await routerFor(prepared)
    // The launch's setup is registered, so the removal waits for it before deleting.
    const launch = router.prepareLaunch()
    const removal = router.removeAccount('work')
    await expect(launch).rejects.toMatchObject({ reason: 'claudeAccountFolderMissing' })
    await removal
    expect(await exists(home)).toBe(false)
  }
)

it("does not set a pinned account up again once that account's removal has begun", async () => {
  const { router, runSetup, home } = await routerFor(false)
  const removal = router.removeAccount('work')
  const launch = preparePinnedClaudeLaunch(router, 'work', 1)
  await expect(launch).rejects.toMatchObject({ reason: 'claudeBotAccountUnavailable' })
  await removal
  expect(runSetup).not.toHaveBeenCalled()
  expect(await exists(home)).toBe(false)
})

it('refuses a launch whose refresh was still running when the account removal began', async () => {
  let finishSetup = (): void => {}
  const gate = new Promise<void>((done) => {
    finishSetup = done
  })
  const { router, runSetup, home } = await routerFor(true, gate, 1_000)
  const launch = router.prepareLaunch()
  let removal: Promise<void> | undefined
  try {
    await vi.waitFor(() => expect(runSetup).toHaveBeenCalled(), { interval: 1 })
    // Removal waits for the refresh; the launch stops waiting for it first.
    removal = router.removeAccount('work')
    await expect(launch).rejects.toMatchObject({ reason: 'claudeAccountFolderMissing' })
  } finally {
    finishSetup()
    await Promise.allSettled([launch, removal])
  }
  expect(await exists(home)).toBe(false)
})

it("refuses a pinned launch as its account unavailable when the account's removal began during its refresh", async () => {
  let finishSetup = (): void => {}
  const gate = new Promise<void>((done) => {
    finishSetup = done
  })
  const { router, runSetup, home } = await routerFor(true, gate)
  const launch = preparePinnedClaudeLaunch(router, 'work', 1_000)
  let removal: Promise<void> | undefined
  try {
    await vi.waitFor(() => expect(runSetup).toHaveBeenCalled(), { interval: 1 })
    // Removal waits for the refresh; the launch stops waiting for it first.
    removal = router.removeAccount('work')
    await expect(launch).rejects.toMatchObject({ reason: 'claudeBotAccountUnavailable' })
  } finally {
    finishSetup()
    await Promise.allSettled([launch, removal])
  }
  expect(await exists(home)).toBe(false)
})
