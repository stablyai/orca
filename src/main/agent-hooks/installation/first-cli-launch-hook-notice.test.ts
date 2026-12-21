import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readAgentHookAdmissionPhase } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type { AgentHookNotice } from '../../../shared/agent-hook-listener/configuration/agent-hook-notice'
import type { AgentHookInstallStatus } from '../../../shared/agent-hook-listener/configuration/agent-hook-types'
import {
  isFreshLocalCliLaunch,
  noteCommittedCliAgentLaunch,
  resetFirstCliLaunchHookNoticeForTesting,
  type CliAgentLaunchCandidate,
  type FirstCliLaunchStore
} from './first-cli-launch-hook-notice'

type Settings = ReturnType<FirstCliLaunchStore['getSettings']>

function profileStore(): FirstCliLaunchStore & { settings: Settings } {
  const initial: Settings = {
    agentHookAdmission: { version: 3, phase: 'awaiting_launch', selectedHookIds: ['codex'] }
  }
  const store = {
    settings: initial,
    getSettings: () => store.settings,
    updateSettingsAndFlush: async (
      updates: Settings,
      options?: { shouldUpdate?: (current: Settings) => boolean }
    ) => {
      if (!options?.shouldUpdate || options.shouldUpdate(store.settings)) {
        store.settings = { ...store.settings, ...updates }
      }
    }
  }
  return store
}

function launch(
  overrides: Partial<CliAgentLaunchCandidate> = {}
): CliAgentLaunchCandidate & { sent: AgentHookNotice[] } {
  const sent: AgentHookNotice[] = []
  return { agent: 'codex', eligible: true, send: (notice) => sent.push(notice), sent, ...overrides }
}

const phaseOf = (store: { settings: Settings }) => readAgentHookAdmissionPhase(store.settings)

const parseFailure: AgentHookInstallStatus = {
  agent: 'codex',
  state: 'error',
  configPath: '/tmp/hooks.json',
  managedHooksPresent: false,
  detail: 'Could not parse Codex hooks.json'
}

describe('first CLI launch hooks notice', () => {
  beforeEach(() => resetFirstCliLaunchHookNoticeForTesting())

  it('settles once on a fresh local CLI launch with a verified install', async () => {
    const store = profileStore()
    const deps = { store, verify: async () => 'installed' as const }
    const first = launch()
    const second = launch()
    expect(
      await Promise.all([
        noteCommittedCliAgentLaunch(first, deps),
        noteCommittedCliAgentLaunch(second, deps)
      ])
    ).toEqual([true, false])
    expect(phaseOf(store)).toBe('settled')
    expect(first.sent).toEqual([{ kind: 'on' }])
    expect(second.sent).toEqual([])
  })

  it('ignores restored, WSL, remote, unselected and bare-shell launches', async () => {
    const store = profileStore()
    const verify = vi.fn(async () => 'installed' as const)
    const fresh = { freshSpawn: true, firstUserInputAt: null }
    expect(isFreshLocalCliLaunch({}, fresh)).toBe(true)
    expect(isFreshLocalCliLaunch({}, { ...fresh, freshSpawn: false })).toBe(false)
    expect(isFreshLocalCliLaunch({ spawnIntent: 'automatic-restore' }, fresh)).toBe(false)
    expect(isFreshLocalCliLaunch({ resumeProviderSession: { id: 's' } }, fresh)).toBe(false)
    expect(isFreshLocalCliLaunch({ wslDistro: 'Ubuntu' }, fresh)).toBe(false)
    expect(isFreshLocalCliLaunch({ connectionId: 'ssh-1' }, fresh)).toBe(false)
    expect(isFreshLocalCliLaunch('typed', { freshSpawn: false, firstUserInputAt: null })).toBe(
      false
    )
    expect(isFreshLocalCliLaunch('typed', { freshSpawn: false, firstUserInputAt: 1 })).toBe(true)
    for (const candidate of [
      launch({ eligible: false }),
      launch({ agent: 'gemini' }),
      launch({ agent: null })
    ]) {
      expect(await noteCommittedCliAgentLaunch(candidate, { store, verify })).toBe(false)
      expect(candidate.sent).toEqual([])
    }
    expect(verify).not.toHaveBeenCalled()
    expect(phaseOf(store)).toBe('awaiting_launch')
  })

  it('shows a failure once per session, stays armed, and settles on a later success', async () => {
    const store = profileStore()
    const reportFailure = vi.fn()
    const failing = { store, reportFailure, verify: async () => parseFailure }
    const first = launch()
    const again = launch()
    await noteCommittedCliAgentLaunch(first, failing)
    await noteCommittedCliAgentLaunch(again, failing)
    expect(first.sent).toEqual([{ kind: 'failed', status: parseFailure }])
    expect(again.sent).toEqual([])
    expect(reportFailure).toHaveBeenCalledTimes(1)
    expect(phaseOf(store)).toBe('awaiting_launch')
    resetFirstCliLaunchHookNoticeForTesting()
    const next = launch()
    expect(
      await noteCommittedCliAgentLaunch(next, { store, verify: async () => 'installed' as const })
    ).toBe(true)
    expect(next.sent).toEqual([{ kind: 'on' }])
  })
})
