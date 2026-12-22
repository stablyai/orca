import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type * as AgentViewService from '../../../claude/agent-view/agent-view-service'
import type { ClaudeProfileRouterSettings } from './claude-profile-router'

const { prepareProfile } = vi.hoisted(() => ({ prepareProfile: vi.fn(async () => {}) }))

vi.mock('../../../claude/agent-view/agent-view-service', async (importOriginal) => {
  const actual = await importOriginal<typeof AgentViewService>()
  return {
    ...actual,
    getClaudeAgentViewService: () => ({ prepareProfile })
  }
})

import { ClaudeProfileRouter } from './claude-profile-router'

function settings(): ClaudeProfileRouterSettings {
  return {
    claudeManagedAccounts: [],
    activeClaudeManagedAccountId: null,
    activeClaudeManagedAccountIdsByRuntime: { host: null, wsl: {} },
    agentStatusHooksEnabled: false,
    disabledTuiAgents: []
  }
}

it('runs a fresh setup after joining one already underway', async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'claude-profile-router-'))
  const { promise: firstStarted, resolve: markFirstStarted } = Promise.withResolvers<void>()
  const { promise: releaseFirst, resolve: releaseFirstSetup } = Promise.withResolvers<void>()
  const runSetup = vi.fn(async () => {
    if (runSetup.mock.calls.length === 1) {
      markFirstStarted()
      await releaseFirst
    }
    return {
      outcome: 'prepared' as const,
      surfaces: { 'settings.json': 'synced' as const },
      warnings: []
    }
  })
  const router = new ClaudeProfileRouter({
    getSettings: settings,
    dataRoot,
    userHome: dataRoot,
    env: {},
    runSetup
  })

  try {
    const olderSetup = router.prepareAccount('acct-1')
    await firstStarted
    const freshSetup = router.prepareAccount('acct-1', 'refresh')
    expect(runSetup).toHaveBeenCalledTimes(1)

    releaseFirstSetup()
    await expect(Promise.all([olderSetup, freshSetup])).resolves.toEqual([
      expect.any(String),
      expect.any(String)
    ])
    expect(runSetup).toHaveBeenCalledTimes(2)
  } finally {
    releaseFirstSetup()
    rmSync(dataRoot, { recursive: true, force: true })
  }
})

it('does not make registration depend on settings sync success', async () => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'claude-profile-router-'))
  const runSetup = vi.fn(async () => ({
    outcome: 'prepared' as const,
    surfaces: { 'settings.json': 'failed' as const },
    warnings: []
  }))
  const router = new ClaudeProfileRouter({
    getSettings: settings,
    dataRoot,
    userHome: dataRoot,
    env: {},
    runSetup
  })

  try {
    await expect(router.prepareAccount('acct-1')).resolves.toContain('acct-1')
    await expect(router.prepareAccount('acct-1', 'refresh')).rejects.toThrow()
  } finally {
    rmSync(dataRoot, { recursive: true, force: true })
  }
})
