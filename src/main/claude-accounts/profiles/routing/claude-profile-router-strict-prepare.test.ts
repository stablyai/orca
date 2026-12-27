import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('../../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ prepareProfile: async () => {} })
}))
vi.mock('../../../claude/cli-capabilities/claude-hook-event-versions', () => ({
  probeRecentClaudeCliVersion: async () => null
}))
import { ClaudeProfileRouter } from './claude-profile-router'
import {
  CLAUDE_BOUND_POINTER_REFUSED,
  claudeBoundPointerPath,
  claudeProfileMarkerPath,
  describeClaudeProfile
} from '../claude-profile-paths'

let dataRoot = ''
afterEach(() => rmSync(dataRoot, { recursive: true, force: true }))

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => (resolve = r))
  return { promise, resolve }
}

function setUpRouter(refreshWaitMs = 0, outcome: 'prepared' | 'refused' = 'prepared') {
  dataRoot = mkdtempSync(join(tmpdir(), 'claude-strict-prepare-'))
  const profile = describeClaudeProfile(dataRoot, 'a1', {
    executionHostId: 'local',
    runtime: 'host'
  })
  mkdirSync(profile.home, { recursive: true })
  const marker = claudeProfileMarkerPath(profile)
  writeFileSync(marker, '')
  const order: string[] = []
  const firstStarted = deferred()
  const firstGate = deferred()
  let calls = 0
  const router = new ClaudeProfileRouter({
    getSettings: () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the router reads only these two settings here.
      ({
        claudeManagedAccounts: [{ id: 'a1', email: 'a1@example.com' }],
        activeClaudeManagedAccountId: 'a1'
      }) as never,
    dataRoot,
    userHome: join(dataRoot, 'user'),
    env: {},
    refreshWaitMs,
    runSetup: async () => {
      const n = ++calls
      order.push(`setup${n}:start`)
      if (n === 1) {
        firstStarted.resolve()
        await firstGate.promise
      }
      order.push(`setup${n}:end`)
      if (n === 2) {
        writeFileSync(marker, '')
      }
      return { outcome, surfaces: {}, warnings: [] }
    }
  })
  // The strict prepare drops the marker before it waits on the first setup.
  const markerDropped = () => vi.waitFor(() => expect(existsSync(marker)).toBe(false))
  return {
    router,
    order,
    firstStarted,
    release: firstGate.resolve,
    markerDropped,
    home: profile.home
  }
}

it('a prepare during a strict prepare waits for it instead of joining the earlier setup', async () => {
  const { router, order, firstStarted, release, markerDropped } = setUpRouter()
  const first = router.prepareAccount('a1')
  await firstStarted.promise
  const strict = router.prepareAccount('a1', 'strict')
  await markerDropped()
  const launch = router.prepareAccount('a1').then(() => order.push('launch:done'))
  release()
  await Promise.all([first, strict, launch])
  expect(order.indexOf('launch:done')).toBeGreaterThan(order.indexOf('setup2:end'))
})

it('a launch that trusted the marker just before a strict prepare waits for it', async () => {
  const { router, order, firstStarted, release, markerDropped } = setUpRouter(60_000)
  // The launch found the marker and waits on its refresh when the strict prepare starts.
  const launch = router.prepareLaunch().then(() => order.push('launch:done'))
  await firstStarted.promise
  const strict = router.prepareAccount('a1', 'strict')
  await markerDropped()
  release()
  await Promise.all([strict, launch])
  expect(order).toContain('setup2:end')
  expect(order.indexOf('launch:done')).toBeGreaterThan(order.indexOf('setup2:end'))
})

it.each(['prepared', 'refused'] as const)(
  'an open bound terminal cannot launch claude while separation is pending (%s)',
  async (outcome) => {
    const { router, firstStarted, release, home } = setUpRouter(0, outcome)
    const pointer = claudeBoundPointerPath(join(dataRoot, 'claude-profiles'), 'a1')
    mkdirSync(join(dataRoot, 'claude-profiles', 'bound'), { recursive: true })
    writeFileSync(pointer, home)
    const strict = router.prepareAccount('a1', 'strict').catch(() => 'failed')
    await firstStarted.promise
    expect(readFileSync(pointer, 'utf8')).toBe(CLAUDE_BOUND_POINTER_REFUSED)
    release()
    await strict
    expect(readFileSync(pointer, 'utf8')).toBe(
      outcome === 'prepared' ? home : CLAUDE_BOUND_POINTER_REFUSED
    )
  }
)
