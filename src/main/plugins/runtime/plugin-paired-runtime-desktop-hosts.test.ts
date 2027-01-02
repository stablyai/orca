import { beforeEach, expect, it, vi } from 'vitest'

const listEnvironments = vi.hoisted(() => vi.fn())
const gatedOff = vi.hoisted(() => vi.fn())
const callRuntimeEnvironment = vi.hoisted(() => vi.fn())

vi.mock('#shared/remote-runtime/host-store/runtime-environment-store', () => ({
  listEnvironments
}))
vi.mock('../../wsl/host-lifecycle/wsl-host-gate', () => ({
  isGatedOffWslHost: gatedOff
}))
vi.mock('../../runtime/environments/connectivity/runtime-environment-manual-disconnect', () => ({
  isRuntimeEnvironmentManuallyDisconnected: () => false
}))
vi.mock('../../runtime/environments/connections/runtime-environment-request-connections', () => ({
  getRuntimeEnvironmentStatusSnapshot: () => undefined
}))
vi.mock('../../runtime/environments/requests/runtime-environment-transport-routing', () => ({
  callRuntimeEnvironment
}))

import { createDesktopPluginPairedRuntimeHosts } from './plugin-paired-runtime-desktop-hosts'

beforeEach(() => {
  listEnvironments
    .mockReset()
    .mockResolvedValue([
      { id: 'paired-server' },
      { id: 'wsl:Ubuntu', orcadDeployment: { kind: 'wsl' } }
    ])
  gatedOff.mockReset().mockReturnValue(false)
  callRuntimeEnvironment.mockReset()
})

it('lists an enabled WSL runtime beside paired servers', async () => {
  await expect(createDesktopPluginPairedRuntimeHosts('/profile').list()).resolves.toEqual([
    { environmentId: 'paired-server', offline: false },
    { environmentId: 'wsl:Ubuntu', offline: false }
  ])
})

it('leaves out a WSL runtime gated off for this launch', async () => {
  gatedOff.mockImplementation((environment: { id: string }) => environment.id === 'wsl:Ubuntu')
  await expect(createDesktopPluginPairedRuntimeHosts('/profile').list()).resolves.toEqual([
    { environmentId: 'paired-server', offline: false }
  ])
})

it('allows long workspace effects without extending other remote mutations', async () => {
  vi.useFakeTimers()
  callRuntimeEnvironment.mockImplementation(
    async (
      _userDataPath: string,
      _environmentId: string,
      method: string,
      _params: unknown,
      timeoutMs?: number
    ) =>
      new Promise((resolve) => {
        // ast-grep-ignore: test-no-real-time-wait -- fake clock drives the delayed host reply.
        setTimeout(() => resolve({ id: method, ok: true, result: { completed: method } }), 15_001)
        // ast-grep-ignore: test-no-real-time-wait -- fake clock models the transport deadline.
        setTimeout(
          () =>
            resolve({
              id: method,
              ok: false,
              error: { code: 'runtime_timeout', message: 'The host did not answer in time.' }
            }),
          timeoutMs ?? 15_000
        )
      })
  )

  try {
    const hosts = createDesktopPluginPairedRuntimeHosts('/profile')
    const effects = Promise.all(
      ['worktree.create', 'agent.launch'].map((method) =>
        hosts.effect('wsl:orca-lab', method, {}, { beforeEffect: () => {} })
      )
    )
    const settled = effects.then(
      (value) => ({ ok: true, value }),
      (error: unknown) => ({ ok: false, error })
    )
    const otherEffect = hosts
      .effect('wsl:orca-lab', 'repo.update', {}, { beforeEffect: () => {} })
      .then(
        (value) => ({ ok: true, value }),
        (error: unknown) => ({ ok: false, error })
      )

    await vi.advanceTimersByTimeAsync(15_001)
    await expect(settled).resolves.toEqual({
      ok: true,
      value: [{ completed: 'worktree.create' }, { completed: 'agent.launch' }]
    })
    await expect(otherEffect).resolves.toMatchObject({
      ok: false,
      error: { code: 'runtime_timeout' }
    })
  } finally {
    vi.clearAllTimers()
    vi.useRealTimers()
  }
})

it('preserves proof that an unavailable workspace mutation was not sent', async () => {
  callRuntimeEnvironment.mockResolvedValue({
    id: 'worktree.create',
    ok: false,
    error: {
      code: 'remote_runtime_unavailable',
      message: 'The host is offline.',
      data: { requestSent: false }
    }
  })

  await expect(
    createDesktopPluginPairedRuntimeHosts('/profile').effect(
      'paired-server',
      'worktree.create',
      {},
      { beforeEffect: () => {} }
    )
  ).rejects.toMatchObject({
    code: 'remote_runtime_unavailable',
    data: { requestSent: false }
  })
})

it('rechecks consent before writing a paired-host mutation', async () => {
  let sent = false
  callRuntimeEnvironment.mockImplementation(async (...args: unknown[]) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the production call's final argument is the complete CallOptions object this boundary observes.
    const options = args.at(-1) as {
      prepareGuard?: () => Promise<() => void>
    }
    const commit = await options.prepareGuard?.()
    commit?.()
    sent = true
    return { id: 'worktree.create', ok: true, result: {} }
  })

  await expect(
    createDesktopPluginPairedRuntimeHosts('/profile').effect(
      'paired-server',
      'worktree.create',
      {},
      {
        beforeEffect: () => {
          throw new Error('consent revoked')
        }
      }
    )
  ).rejects.toThrow('consent revoked')
  expect(sent).toBe(false)
})
