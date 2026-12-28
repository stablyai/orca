// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import type { RepoHookSettings } from '#shared/workspace-setup/orca-yaml-hook-types'
import { useAppStore } from '@/store/index'
// updateRepo loads this on first use, which can outlast waitFor on a busy CI machine.
import '@/store/repos/repo-deferred-actions'
import { getRepoRowIdentity } from '@/store/repos/repo-host-identity'
import type { RepoUpdate } from '@/store/repos/repo-state'
import { StartupPolicyPicks } from './startup-policy-picks'

type HostAnswer = 'saves' | 'refuses' | 'has-no-row' | 'is-older'

const row = (executionHostId: Repo['executionHostId'], setup: string): Repo => ({
  id: 'r',
  path: '/r',
  displayName: 'r',
  badgeColor: '#666',
  addedAt: 1,
  executionHostId,
  hookSettings: { mode: 'auto', scripts: { setup, archive: '' } }
})
const local = row('local', 'local setup')
const ssh = row('ssh:box', 'ssh setup')
const localKey = getRepoRowIdentity(local)
const sshKey = getRepoRowIdentity(ssh)

/** The host's own rows; each save waits until the test answers it. */
let saved: Record<string, RepoHookSettings>
let waiting: ((answer: HostAnswer) => void)[]

async function answer(next: HostAnswer): Promise<void> {
  await vi.waitFor(() => expect(waiting).toHaveLength(1))
  waiting.shift()?.(next)
}

beforeEach(() => {
  saved = { local: local.hookSettings!, 'ssh:box': ssh.hookSettings! }
  waiting = []
  vi.stubGlobal('api', {
    repos: {
      update: async ({ hostId, updates }: { hostId: string; updates: RepoUpdate }) => {
        const reply = await new Promise<HostAnswer>((resolve) => waiting.push(resolve))
        if (reply === 'refuses') {
          throw new Error('host unreachable')
        }
        if (reply === 'has-no-row') {
          return null
        }
        const { hookSettings = saved[hostId]!, setupAgentStartupPolicy } = updates
        saved[hostId] = {
          ...hookSettings,
          ...(reply === 'saves' && setupAgentStartupPolicy ? { setupAgentStartupPolicy } : {})
        }
        return { ...(hostId === 'local' ? local : ssh), hookSettings: saved[hostId] }
      }
    }
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  useAppStore.setState({ repos: [local, ssh] })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('ends on the last pick when the choice is flipped while an earlier one saves', async () => {
  const picks = new StartupPolicyPicks()
  void picks.pick(localKey, 'wait-for-setup')
  await vi.waitFor(() => expect(waiting).toHaveLength(1))
  void picks.pick(localKey, 'start-immediately')
  void picks.pick(localKey, 'wait-for-setup')
  const last = picks.pick(localKey, 'start-immediately')
  // Any change to the project list: the row still reads as the last pick, whose save has not run.
  picks.dropSettled()
  expect(picks.get(localKey)).toBe('start-immediately')
  await answer('saves')
  await answer('saves')
  expect(await last).toBe(true)
  expect(saved.local?.setupAgentStartupPolicy).toBe('start-immediately')
  expect(picks.get(localKey)).toBeUndefined()
})

it.each([
  ['refuses', false],
  ['saves', true]
] as const)(
  'saves once when the choice was flipped away and back while its host %s it',
  async (hostAnswer, outcome) => {
    const picks = new StartupPolicyPicks()
    const first = picks.pick(localKey, 'wait-for-setup')
    await vi.waitFor(() => expect(waiting).toHaveLength(1))
    const flippedAway = picks.pick(localKey, 'start-immediately')
    const flippedBack = picks.pick(localKey, 'wait-for-setup')
    const waited = picks.saveUnsaved(localKey)
    await answer(hostAnswer)
    expect(await Promise.all([first, flippedBack, waited])).toEqual([outcome, outcome, outcome])
    expect(await flippedAway).toBe(true)
    expect(waiting).toEqual([])
  }
)

it.each(['refuses', 'has-no-row'] as const)(
  'saves a pick that failed (%s) again on its own host, but not for a Create that waited for that save',
  async (failure) => {
    const picks = new StartupPolicyPicks()
    picks.hold(new Set([sshKey]))
    const refused = picks.pick(sshKey, 'wait-for-setup')
    const waited = picks.saveUnsaved(sshKey)
    await answer(failure)
    expect(await refused).toBe(false)
    expect(await waited).toBe(false)
    expect(picks.get(sshKey)).toBe('wait-for-setup')
    expect(picks.get(localKey)).toBeUndefined()
    expect(await picks.saveUnsaved(localKey)).toBe(true)

    const retried = picks.saveUnsaved(sshKey)
    await answer('saves')
    expect(await retried).toBe(true)
    expect(saved['ssh:box']?.setupAgentStartupPolicy).toBe('wait-for-setup')
    expect(saved.local?.setupAgentStartupPolicy).toBeUndefined()
  }
)

it('forgets a refused pick once its row held that value, so a later change elsewhere stands', async () => {
  const picks = new StartupPolicyPicks()
  picks.hold(new Set([localKey]))
  const refused = picks.pick(localKey, 'wait-for-setup')
  await answer('refuses')
  await refused
  for (const setupAgentStartupPolicy of ['wait-for-setup', 'start-immediately'] as const) {
    const changed = { ...local, hookSettings: { ...saved.local!, setupAgentStartupPolicy } }
    useAppStore.setState({ repos: [changed, ssh] })
    picks.dropSettled()
  }
  expect(picks.get(localKey)).toBeUndefined()
  expect(await picks.saveUnsaved(localKey)).toBe(true)
  expect(waiting).toEqual([])
})

it('keeps a setup script saved elsewhere on an older host that drops the policy-only field', async () => {
  const picks = new StartupPolicyPicks()
  saved.local = { mode: 'auto', scripts: { setup: 'newer setup', archive: '' } }
  const picked = picks.pick(localKey, 'wait-for-setup')
  await answer('is-older')
  await answer('is-older')
  expect(await picked).toBe(true)
  expect(saved.local?.scripts.setup).toBe('newer setup')
  expect(saved.local?.setupAgentStartupPolicy).toBe('wait-for-setup')
})

it('forgets a refused pick once no composer or running Create holds its row', async () => {
  const picks = new StartupPolicyPicks()
  const closeComposer = picks.hold(new Set([localKey, sshKey]))
  const endCreate = picks.hold(new Set([localKey]))
  void picks.pick(localKey, 'wait-for-setup')
  void picks.pick(localKey, 'start-immediately')
  const refused = picks.pick(localKey, 'wait-for-setup')
  await answer('refuses')
  expect(await refused).toBe(false)
  closeComposer()
  expect(picks.get(localKey)).toBe('wait-for-setup')
  endCreate()
  expect(picks.get(localKey)).toBeUndefined()
})

it('still saves the last pick of a composer that closed while an earlier one was saving', async () => {
  const picks = new StartupPolicyPicks()
  const closeComposer = picks.hold(new Set([sshKey]))
  void picks.pick(sshKey, 'wait-for-setup')
  await vi.waitFor(() => expect(waiting).toHaveLength(1))
  const last = picks.pick(sshKey, 'start-immediately')
  closeComposer()
  await answer('saves')
  await answer('saves')
  expect(await last).toBe(true)
  expect(saved['ssh:box']?.setupAgentStartupPolicy).toBe('start-immediately')
})
