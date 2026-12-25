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
import { ClaudeProfileRouter } from '../profiles/routing/claude-profile-router'
import { ClaudeAccountSelection } from './claude-account-selection'

let dataRoot = ''
afterEach(() => rmSync(dataRoot, { recursive: true, force: true }))

function setUp() {
  dataRoot = mkdtempSync(join(tmpdir(), 'claude-removal-race-'))
  let settings = {
    claudeManagedAccounts: [{ id: 'a1', email: 'a1@example.com' }],
    activeClaudeManagedAccountId: null
  }
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  const router = new ClaudeProfileRouter({
    getSettings: () => settings as never,
    dataRoot,
    userHome: join(dataRoot, 'user'),
    env: {},
    runSetup: (async ({ profile }: { profile: { home: string } }) => {
      await gate
      mkdirSync(profile.home, { recursive: true })
      return { outcome: 'prepared', surfaces: {}, warnings: [] }
    }) as never
  })
  const selection = new ClaudeAccountSelection(
    {
      getSettings: () => settings as never,
      updateSettings: (patch) => (settings = { ...settings, ...patch } as never)
    },
    { evictInactiveClaudeCache: () => {}, refreshForClaudeAccountChange: async () => {} } as never,
    {
      router,
      syncForCurrentSelection: async () => {},
      publishAll: async () => {},
      removeAccountFolder: (id: string, _target: unknown, onDeleted?: () => void) =>
        router.removeAccount(id, onDeleted)
    } as never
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

it('a launch whose setup finished as the removal began is refused', async () => {
  const { router, selection, release, home } = setUp()
  const launch = router.prepareAccount('a1').catch(() => 'refused')
  const removal = selection.remove('a1')
  // The removal is queued behind the running setup before that setup may finish.
  await new Promise((resolve) => setTimeout(resolve, 20))
  release()
  await removal
  expect(await launch).toBe('refused')
  expect(existsSync(home)).toBe(false)
})
