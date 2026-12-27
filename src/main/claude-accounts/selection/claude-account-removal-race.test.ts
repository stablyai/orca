import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ prepareProfile: async () => {} })
}))
vi.mock('../../claude/cli-capabilities/claude-hook-event-versions', () => ({
  probeRecentClaudeCliVersion: async () => null
}))
import { claudeBoundPointerPath } from '../profiles/claude-profile-paths'
import { ClaudeProfileRouter } from '../profiles/routing/claude-profile-router'
import { ClaudeAccountSelection } from './claude-account-selection'

let dataRoot = ''
afterEach(() => rmSync(dataRoot, { recursive: true, force: true }))

/** Stubs carry only the members the removal and the setup read. */
function stub<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every stub below has each member these tests reach.
  return value as T
}

function setUp() {
  dataRoot = mkdtempSync(join(tmpdir(), 'claude-removal-race-'))
  let settings = {
    claudeManagedAccounts: [{ id: 'a1', email: 'a1@example.com' }],
    activeClaudeManagedAccountId: null
  }
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  const router = new ClaudeProfileRouter({
    getSettings: () => stub(settings),
    dataRoot,
    userHome: join(dataRoot, 'user'),
    env: {},
    runSetup: async ({ profile }) => {
      await gate
      mkdirSync(profile.home, { recursive: true })
      return { outcome: 'prepared', surfaces: {}, warnings: [] }
    }
  })
  const selection = new ClaudeAccountSelection(
    {
      getSettings: () => stub(settings),
      updateSettings: (patch) => (settings = stub({ ...settings, ...patch }))
    },
    stub({ evictInactiveClaudeCache: () => {}, refreshForClaudeAccountChange: async () => {} }),
    stub({
      router,
      syncForCurrentSelection: async () => {},
      publishAll: async () => {},
      removeAccountFolder: (id: string, _target: unknown, onDeleted?: () => void) =>
        router.removeAccount(id, onDeleted)
    })
  )
  return { router, selection, release, home: router.accountHome('a1') }
}

it('a launch waiting on the removal is refused instead of recreating the folder', async () => {
  const { router, selection, release, home } = setUp()
  release()
  await router.prepareAccount('a1')
  const launches: Promise<unknown>[] = []
  const removeAccount = router.removeAccount.bind(router)
  router.removeAccount = (id, onDeleted) => {
    const removal = removeAccount(id, onDeleted)
    launches.push(router.prepareAccount('a1').catch(() => 'refused'))
    return removal
  }
  await selection.remove('a1')
  expect(await Promise.all(launches)).toEqual(['refused'])
  expect(existsSync(home)).toBe(false)
})

it('a setup that starts only after the removal ended never recreates the folder', async () => {
  const { router, selection, release, home } = setUp()
  release()
  await router.prepareAccount('a1')
  await selection.remove('a1')
  await expect(router.prepareAccount('a1', 'strict')).rejects.toThrow()
  expect(existsSync(home)).toBe(false)
  // An account not saved yet still sets up: that is how a sign-in starts.
  await expect(router.prepareAccount('new-sign-in')).resolves.toBeTruthy()
})

it('a pointer that cannot be refused stops the removal with the account intact', async () => {
  const { router, selection, release, home } = setUp()
  release()
  await router.prepareAccount('a1')
  const pointer = claudeBoundPointerPath(join(dataRoot, 'claude-profiles'), 'a1')
  mkdirSync(pointer, { recursive: true })
  await expect(selection.remove('a1')).rejects.toThrow()
  expect(existsSync(home)).toBe(true)
  expect(router.savedAccount('a1')).toBeDefined()
})

it('a launch whose setup finished as the removal began is refused', async () => {
  const { router, selection, release, home } = setUp()
  const removeAccount = vi.spyOn(router, 'removeAccount')
  const launch = router.prepareAccount('a1').catch(() => 'refused')
  const removal = selection.remove('a1')
  // The removal is queued behind the running setup before that setup may finish.
  await vi.waitFor(() => expect(removeAccount).toHaveBeenCalled())
  release()
  await removal
  expect(await launch).toBe('refused')
  expect(existsSync(home)).toBe(false)
})
