import { toast } from 'sonner'
import { afterEach, expect, it, vi } from 'vitest'
import { openOrchestrationDispatch } from './open-agent-message-sender'
import { showChatOpenUnavailable } from './chat-open-failure-toast'
import { openOnOrcaHost, openOrcaAddress } from './open-on-orca-host'
import { runtimeTargetForInstallation } from '@/runtime/hosts/selection/runtime-target-for-installation'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'

vi.mock('sonner', () => ({ toast: { info: vi.fn(), error: vi.fn() } }))
vi.mock('./open-agent-message-sender', () => ({ openOrchestrationDispatch: vi.fn(async () => {}) }))
vi.mock('./chat-open-failure-toast', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  showChatOpenUnavailable: vi.fn()
}))

afterEach(() => {
  vi.clearAllMocks()
})

it('shows the shared chat open toast when the linked chat does not open', async () => {
  await openOrcaAddress({ kind: 'local' }, 'orca_session_id:chat_aaaaaaaa', 'Tech Lead')
  const feedback = vi.mocked(openOrchestrationDispatch).mock.calls[0]?.[3]
  const context = { detail: 'session_not_found', retry: vi.fn() }
  feedback?.open?.unavailable('Tech Lead', context)

  expect(showChatOpenUnavailable).toHaveBeenCalledWith(context, 'Tech Lead')
  expect(toast.info).not.toHaveBeenCalled()
})

it('says so and opens nothing when the Orca a sender is on was never verified', async () => {
  await openOnOrcaHost(undefined, 'orca_session_id:chat_aaaaaaaa', 'Tech Lead')

  expect(toast.info).toHaveBeenCalledOnce()
  expect(openOrchestrationDispatch).not.toHaveBeenCalled()
})

it('trusts no host when two claim the same installation id, even with one offline', () => {
  const claiming = (installationId: string, online = true) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
    ({
      status: online ? { hostDescriptor: { installationId } } : null,
      snapshot: { status: { hostDescriptor: { installationId } } },
      checkedAt: 1
    }) as unknown as RuntimeEnvironmentStatus
  const targetFor = (hosts: [string, RuntimeEnvironmentStatus][]) =>
    runtimeTargetForInstallation(
      { ownLineageInstallationId: 'install_own', removedRuntimeEnvironmentIds: new Set() },
      new Map(hosts),
      'install_c'
    )

  expect(targetFor([['env_c', claiming('install_c')]])).toEqual({
    kind: 'environment',
    environmentId: 'env_c'
  })
  expect(
    targetFor([
      ['env_a', claiming('install_c', false)],
      ['env_c', claiming('install_c')]
    ])
  ).toBe('unsure')
})
