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
const { updateRepo } = useAppStore.getState()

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
  useAppStore.setState({ repos: [local, ssh], updateRepo })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('ends on the last pick when the choice is flipped while an earlier one saves', async () => {
  const picks = new StartupPolicyPicks()
  void picks.pick(sshKey, 'wait-for-setup')
  await vi.waitFor(() => expect(waiting).toHaveLength(1))
  void picks.pick(sshKey, 'start-immediately')
  void picks.pick(sshKey, 'wait-for-setup')
  const last = picks.pick(sshKey, 'start-immediately')
  await answer('saves')
  // The row now reads as the first pick; the form still shows the last one.
  await vi.waitFor(() => expect(waiting).toHaveLength(1))
  expect(picks.get(sshKey)?.policy).toBe('start-immediately')
  await answer('saves')
  expect(await last).toBe(true)
  expect(saved['ssh:box']?.setupAgentStartupPolicy).toBe('start-immediately')
  expect(picks.get(sshKey)).toBeUndefined()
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
    const create = picks.settle(localKey, picks.get(localKey))
    await answer(hostAnswer)
    expect(await Promise.all([first, flippedBack, create])).toEqual([outcome, outcome, outcome])
    expect(await flippedAway).toBe(true)
    expect(waiting).toEqual([])
  }
)

it.each(['refuses', 'has-no-row'] as const)(
  'drops a pick its host %s, and stops the Create pressed with it without saving again',
  async (failure) => {
    const picks = new StartupPolicyPicks()
    const refused = picks.pick(sshKey, 'wait-for-setup')
    const pressedWith = picks.get(sshKey)
    await answer(failure)
    expect(await refused).toBe(false)
    expect(picks.get(sshKey)).toBeUndefined()
    expect(await picks.settle(sshKey, pressedWith)).toBe(false)
    expect(await picks.settle(sshKey, undefined)).toBe(true)
    expect(waiting).toEqual([])

    const again = picks.pick(sshKey, 'wait-for-setup')
    await answer('saves')
    expect(await again).toBe(true)
    expect(await picks.settle(sshKey, pressedWith)).toBe(true)
    expect(saved['ssh:box']?.setupAgentStartupPolicy).toBe('wait-for-setup')
    expect(saved.local?.setupAgentStartupPolicy).toBeUndefined()
  }
)

it('makes a Create wait for a newer pick of its project', async () => {
  const picks = new StartupPolicyPicks()
  void picks.pick(localKey, 'wait-for-setup')
  const pressedWith = picks.get(localKey)
  void picks.pick(localKey, 'start-immediately')
  const create = picks.settle(localKey, pressedWith)
  await answer('saves')
  await answer('refuses')
  expect(await create).toBe(false)
})

it('counts a save that throws as refused, with no unhandled rejection', async () => {
  const unhandled = vi.fn()
  process.on('unhandledRejection', unhandled)
  useAppStore.setState({ updateRepo: () => Promise.reject(new Error('chunk not loaded')) })
  const picks = new StartupPolicyPicks()
  void picks.pick(localKey, 'wait-for-setup')
  const pressedWith = picks.get(localKey)
  await vi.waitFor(() => expect(picks.get(localKey)).toBeUndefined())
  await new Promise((resolve) => setTimeout(resolve))
  process.off('unhandledRejection', unhandled)
  expect(unhandled).not.toHaveBeenCalled()
  expect(await picks.settle(localKey, pressedWith)).toBe(false)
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
