import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { ClaudeManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import { provisionClaudeAccountProfile } from '../setup/claude-profile-setup'
import { ClaudeProfileRouter } from './claude-profile-router'
import { ClaudePreparedAccountRefresh } from './claude-prepared-account-refresh'

vi.mock('../../../claude/agent-view/agent-view-service', () => ({
  getClaudeAgentViewService: () => ({ prepareProfile: async () => {} })
}))

const roots: string[] = []
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })))

const account = (id: string): ClaudeManagedAccount => ({
  id,
  email: `${id}@example.com`,
  managedAuthPath: '',
  authMethod: 'subscription-oauth',
  createdAt: 1,
  updatedAt: 1,
  lastAuthenticatedAt: 1
})

it.each([2, 20])('startup refresh brings all %i prepared accounts up to date', async (count) => {
  const root = mkdtempSync(join(tmpdir(), 'orca-claude-refresh-'))
  roots.push(root)
  const userHome = join(root, 'user')
  mkdirSync(join(userHome, '.claude'), { recursive: true })
  const save = (value: number): void =>
    writeFileSync(join(userHome, '.claude', 'settings.json'), JSON.stringify({ value }))
  save(1)
  const prepared = Array.from({ length: count }, (_, index) => `acct-${index}`)
  const ids = [...prepared, 'never-used']
  const stats = { runs: 0, running: 0, maxRunning: 0 }
  const router = new ClaudeProfileRouter({
    dataRoot: join(root, 'data'),
    userHome,
    env: {},
    getSettings: () => ({
      claudeManagedAccounts: ids.map(account),
      activeClaudeManagedAccountId: null,
      activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: {} },
      agentStatusHooksEnabled: false,
      disabledTuiAgents: []
    }),
    runSetup: async (job) => {
      stats.runs += 1
      stats.maxRunning = Math.max(stats.maxRunning, ++stats.running)
      try {
        return await provisionClaudeAccountProfile({ ...job, installHooks: null })
      } finally {
        stats.running -= 1
      }
    }
  })
  for (const id of prepared) {
    await router.prepareAccount(id)
  }
  // Saved while Orca was closed; no account launches afterwards.
  save(2)
  stats.runs = 0

  const refresh = new ClaudePreparedAccountRefresh(router)
  // Removal started for this one; the refresh must not prepare (and so recreate) it.
  const removed = prepared[0]
  refresh.fence(removed)
  const refreshed = prepared.slice(1)
  await refresh.run(ids)

  const value = (id: string): unknown =>
    JSON.parse(readFileSync(join(router.accountHome(id), 'settings.json'), 'utf8')).value
  expect(refreshed.map(value)).toEqual(refreshed.map(() => 2))
  expect(value(removed)).toBe(1)
  // One setup per prepared account, never two at once; an account never set up stays absent.
  expect(stats.runs).toBe(count - 1)
  expect(stats.maxRunning).toBe(1)
  expect(existsSync(router.accountHome('never-used'))).toBe(false)
})
