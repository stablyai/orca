import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('../../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ prepareProfile: async () => {} })
}))
import { ClaudeProfileRouter } from './claude-profile-router'
import { claudeProfileMarkerPath, describeClaudeProfile } from '../claude-profile-paths'

let dataRoot = ''
const settle = async () => {
  for (let i = 0; i < 20; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}
afterEach(() => rmSync(dataRoot, { recursive: true, force: true }))

it('a launch during a strict prepare waits for it instead of joining the earlier setup', async () => {
  dataRoot = mkdtempSync(join(tmpdir(), 'claude-strict-prepare-'))
  const profile = describeClaudeProfile(dataRoot, 'a1', {
    executionHostId: 'local',
    runtime: 'host'
  })
  mkdirSync(profile.home, { recursive: true })
  const marker = claudeProfileMarkerPath(profile)
  writeFileSync(marker, '')
  const order: string[] = []
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  let calls = 0
  const router = new ClaudeProfileRouter({
    getSettings: () => ({ claudeManagedAccounts: [{ id: 'a1' }] }) as never,
    dataRoot,
    env: {},
    runSetup: (async () => {
      const n = ++calls
      order.push(`setup${n}:start`)
      if (n === 1) {
        await gate
      }
      order.push(`setup${n}:end`)
      if (n === 2) {
        writeFileSync(marker, '')
      }
      return { outcome: 'prepared', surfaces: {}, warnings: [] }
    }) as never
  })
  const first = router.prepareAccount('a1')
  await settle()
  const strict = router.prepareAccount('a1', true)
  await settle()
  expect(existsSync(marker)).toBe(false)
  const launch = router.prepareAccount('a1').then(() => order.push('launch:done'))
  release()
  await Promise.all([first, strict, launch])
  expect(order.indexOf('launch:done')).toBeGreaterThan(order.indexOf('setup2:end'))
})
