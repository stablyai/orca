import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  RuntimeRemoteFetchController,
  type RemoteTrackingBase
} from './runtime-remote-fetch-controller'
import { runRemoteTrackingBaseFetch } from './runtime-remote-tracking-base-fetch'
import {
  createLocalRepoRefMaintenanceTarget,
  disposeLocalRepoRefMaintenance,
  getLocalRepoRefMaintenance,
  setRepoMaintenanceActivityProbe,
  setRepoRefMaintenanceBusyProbe
} from '../../git/refs/maintenance/local-repo-ref-maintenance'

vi.mock('./runtime-remote-tracking-base-fetch', () => ({
  runRemoteTrackingBaseFetch: vi.fn()
}))

const approachedCheckouts = vi.hoisted((): string[] => [])

vi.mock('../../git/refs/maintenance/repo-pack-repack-store', async (original) => ({
  ...(await original<object>()),
  isMappedDriveClassificationVerified: async (repoPath: string) => {
    approachedCheckouts.push(repoPath)
    return false
  }
}))

const canonical = 'local::/fixtures/source/.git'
const sibling = 'local::/fixtures/sibling/.git'
const baseFor = (remote: string): RemoteTrackingBase => ({
  remote,
  branch: 'main',
  base: `${remote}/main`,
  ref: `refs/remotes/${remote}/main`
})

afterEach(async () => {
  await disposeLocalRepoRefMaintenance()
  setRepoMaintenanceActivityProbe(null)
  approachedCheckouts.length = 0
  vi.useRealTimers()
  vi.mocked(runRemoteTrackingBaseFetch).mockReset()
  vi.restoreAllMocks()
})

it('holds only the source repository while concurrent task refreshes are outstanding', async () => {
  const controller = new RuntimeRemoteFetchController()
  vi.spyOn(controller, 'getCanonicalRepoKey').mockResolvedValue(canonical)
  const regular = createLocalRepoRefMaintenanceTarget({
    key: canonical,
    repoPath: '/fixtures/source'
  })
  const another = createLocalRepoRefMaintenanceTarget({
    key: sibling,
    repoPath: '/fixtures/sibling'
  })
  const one = Promise.withResolvers<{ stdout: string; stderr: string }>()
  const two = Promise.withResolvers<{ stdout: string; stderr: string }>()
  const secondChild = Promise.withResolvers<void>()
  vi.mocked(runRemoteTrackingBaseFetch).mockImplementation((_path, base, options) => {
    if (base.remote === 'origin') {
      return one.promise
    }
    options.observeChildTermination?.(secondChild.promise, true)
    return two.promise
  })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  let regularBusy = false
  setRepoRefMaintenanceBusyProbe(canonical, () => regularBusy)

  const first = controller.getOrStartRemoteTrackingBaseRefresh(
    '/fixtures/member-a',
    baseFor('origin'),
    {},
    'hold-only'
  )
  const second = controller.getOrStartRemoteTrackingBaseRefresh(
    '/fixtures/member-b',
    baseFor('upstream'),
    {},
    'hold-only'
  )
  await vi.waitFor(() => expect(runRemoteTrackingBaseFetch).toHaveBeenCalledTimes(2))
  try {
    expect(regular.isBusy?.()).toBe(true)
    expect(another.isBusy?.()).toBe(false)
    one.resolve({ stdout: '', stderr: '' })
    expect(await first).toEqual({ ok: true })
    expect(regular.isBusy?.()).toBe(true)
    regularBusy = true
    two.reject(new Error('fixture fetch failure'))
    expect(await second).toEqual({ ok: false, errorKind: 'git_error' })
    expect(regular.isBusy?.()).toBe(true)
    regularBusy = false
    expect(regular.isBusy?.()).toBe(true)
    secondChild.resolve()
    await vi.waitFor(() => expect(regular.isBusy?.()).toBe(false))
  } finally {
    one.resolve({ stdout: '', stderr: '' })
    secondChild.resolve()
    two.resolve({ stdout: '', stderr: '' })
    await Promise.allSettled([first, second])
  }
})

it('leaves a scheduled maintenance opportunity attached to its original checkout', async () => {
  vi.useFakeTimers()
  setRepoMaintenanceActivityProbe(() => false)
  const controller = new RuntimeRemoteFetchController()
  vi.spyOn(controller, 'getCanonicalRepoKey').mockResolvedValue(canonical)
  vi.mocked(runRemoteTrackingBaseFetch).mockResolvedValue({ stdout: '', stderr: '' })
  const scheduler = getLocalRepoRefMaintenance()
  const original = createLocalRepoRefMaintenanceTarget({
    key: canonical,
    repoPath: '/fixtures/source'
  })
  const attempts: string[] = []
  scheduler.arm({
    ...original,
    isOptedOut: async () => {
      attempts.push('/fixtures/source')
      return true
    }
  })

  expect(
    await controller.getOrStartRemoteTrackingBaseRefresh(
      '/fixtures/member',
      baseFor('origin'),
      {},
      'hold-only'
    )
  ).toEqual({ ok: true })
  await vi.advanceTimersToNextTimerAsync()
  await scheduler.whenAttemptSettled()
  expect(attempts).toEqual(['/fixtures/source'])
})

it('shares the Git key with a linked checkout and still schedules ordinary refresh maintenance', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-task-maintenance-'))
  try {
    const source = join(dir, 'source')
    const member = join(dir, 'member')
    const git = (...args: string[]): void => {
      execFileSync('git', args, {
        cwd: dir,
        env: {
          ...process.env,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: join(dir, 'no-git-config')
        },
        stdio: 'pipe'
      })
    }
    git('init', source)
    git(
      '-C',
      source,
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit',
      '--allow-empty',
      '-m',
      'Fixture baseline'
    )
    git('-C', source, 'worktree', 'add', '--detach', member, 'HEAD')

    const controller = new RuntimeRemoteFetchController()
    const sourceKey = await controller.getCanonicalRepoKey(source)
    expect(await controller.getCanonicalRepoKey(member)).toBe(sourceKey)

    vi.useFakeTimers()
    setRepoMaintenanceActivityProbe(() => false)
    vi.mocked(runRemoteTrackingBaseFetch).mockResolvedValue({ stdout: '', stderr: '' })
    expect(
      await controller.getOrStartRemoteTrackingBaseRefresh(source, baseFor('origin'), {})
    ).toEqual({ ok: true })
    await vi.advanceTimersToNextTimerAsync()
    await getLocalRepoRefMaintenance().whenAttemptSettled()
    expect(approachedCheckouts).toEqual([source])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
