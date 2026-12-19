import { afterEach, describe, expect, it, vi } from 'vitest'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import {
  effectiveAgentLaunchPreferences,
  type AgentLaunchPreferences
} from './host-agent-launch-preferences-resource'
import type { AgentLaunchSettingsOwner } from './agent-launch-settings-transport'
import type { ProspectiveWorkspace } from '@/lib/agent-session/launch/routing/agent-launch-route-input'

type HostRead = {
  promise: Promise<unknown>
  answer: (defaultTuiAgent: TuiAgent) => void
  fail: () => void
}
const hostReads = vi.hoisted(() => new Map<string, HostRead[]>())
const settingsListeners = vi.hoisted(() => new Set<(owner: AgentLaunchSettingsOwner) => void>())

vi.mock('./agent-launch-settings-transport', () => ({
  subscribeHostAgentLaunchSettings: (listener: (owner: AgentLaunchSettingsOwner) => void) => {
    settingsListeners.add(listener)
    return () => settingsListeners.delete(listener)
  },
  readHostAgentLaunchDefaults: (owner: AgentLaunchSettingsOwner) => {
    const { promise, resolve, reject } = Promise.withResolvers<unknown>()
    const reads = hostReads.get(owner.environmentId) ?? []
    reads.push({
      promise,
      answer: (defaultTuiAgent) =>
        resolve({ settings: { defaultTuiAgent, disabledTuiAgents: [] }, structuredKnown: false }),
      fail: () => reject(new Error('host unreachable'))
    })
    hostReads.set(owner.environmentId, reads)
    return promise
  }
}))

const { useAppStore } = await import('@/store/index')
const { ensureAgentLaunchPreferences, readAnsweredAgentLaunchPreferencesForWorkspace } =
  await import('./use-host-agent-launch-preferences')

const hostWorkspace = (environmentId: string): ProspectiveWorkspace => ({
  kind: 'git-worktree',
  runtimeEnvironmentId: environmentId
})
const ensure = (environmentId: string) =>
  ensureAgentLaunchPreferences(useAppStore.getState(), hostWorkspace(environmentId))
const answered = (environmentId: string) =>
  readAnsweredAgentLaunchPreferencesForWorkspace(
    useAppStore.getState(),
    hostWorkspace(environmentId)
  )
const readCount = (environmentId: string): number => hostReads.get(environmentId)?.length ?? 0
const lastRead = (environmentId: string): HostRead | undefined =>
  hostReads.get(environmentId)?.at(-1)

async function answerHost(environmentId: string, defaultTuiAgent: TuiAgent): Promise<void> {
  const read = lastRead(environmentId)
  read?.answer(defaultTuiAgent)
  await read?.promise
}

async function failHost(environmentId: string): Promise<void> {
  const read = lastRead(environmentId)
  read?.fail()
  await read?.promise.catch(() => undefined)
}

async function launchPastFirstReadDeadline(environmentId: string): Promise<void> {
  vi.useFakeTimers()
  const launch = ensure(environmentId)
  await vi.advanceTimersByTimeAsync(3_000)
  await expect(launch).resolves.toMatchObject({ defaultTuiAgent: null })
}

describe('host agent launch preferences resource', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('waits for a cold host instead of reporting inherited preferences', async () => {
    const launch = ensure('env-cold')
    expect(answered('env-cold')).toBeNull()
    await answerHost('env-cold', 'antigravity')
    await expect(launch).resolves.toMatchObject({ defaultTuiAgent: 'antigravity' })
    expect(answered('env-cold')?.defaultTuiAgent).toBe('antigravity')
  })

  it("keeps a slow host's answer that lands after the last launch released it", async () => {
    await launchPastFirstReadDeadline('env-slow')
    await answerHost('env-slow', 'antigravity')
    expect(answered('env-slow')?.defaultTuiAgent).toBe('antigravity')
    await expect(ensure('env-slow')).resolves.toMatchObject({ defaultTuiAgent: 'antigravity' })
    expect(readCount('env-slow')).toBe(1)
  })

  it('does not cache a read that fails after the last launch released it', async () => {
    await launchPastFirstReadDeadline('env-down')
    await failHost('env-down')
    expect(answered('env-down')).toBeNull()
    void ensure('env-down')
    expect(readCount('env-down')).toBe(2)
  })

  it('drops an unheld answer when the host settings change', async () => {
    const launch = ensure('env-changed')
    await answerHost('env-changed', 'antigravity')
    await launch
    settingsListeners.forEach((listener) => listener({ environmentId: 'env-changed' }))
    expect(answered('env-changed')).toBeNull()
    void ensure('env-changed')
    expect(readCount('env-changed')).toBe(2)
  })
})

const desktop: AgentLaunchPreferences = { defaultTuiAgent: null, disabledTuiAgents: ['codex'] }
const owner = {
  environmentId: 'env-1',
  pairingRevision: getRuntimeEnvironmentRevision('env-1'),
  runtimeId: undefined
}

describe('effectiveAgentLaunchPreferences', () => {
  it('uses the desktop hidden agents until the host list is set', () => {
    const host = {
      defaultTuiAgent: null,
      disabledTuiAgents: [],
      disabledTuiAgentsCustomized: false
    }
    expect(effectiveAgentLaunchPreferences(owner, desktop, host).disabledTuiAgents).toEqual([
      'codex'
    ])
  })

  it('lets a deliberately empty host list win once set', () => {
    const host = {
      defaultTuiAgent: null,
      disabledTuiAgents: [],
      disabledTuiAgentsCustomized: true
    }
    expect(effectiveAgentLaunchPreferences(owner, desktop, host).disabledTuiAgents).toEqual([])
  })
})
