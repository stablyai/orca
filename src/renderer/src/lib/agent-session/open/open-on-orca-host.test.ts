import { toast } from 'sonner'
import { afterEach, expect, it, vi } from 'vitest'
import { openOrchestrationDispatch } from './open-agent-message-sender'
import { showChatOpenUnavailable } from './chat-open-failure-toast'
import { openOnOrcaHost, openOrcaAddress } from './open-on-orca-host'
import { useAppStore } from '@/store/index'
import type { RuntimeEnvironmentStatus } from '#shared/remote-runtime/host-status/runtime-host-status'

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

it('opens a sender only on the one connected host with its installation id, else says so', async () => {
  const claiming = (online = true) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double carrying only the fields the code under test reads.
    ({
      status: online ? { hostDescriptor: { installationId: 'install_c' } } : null,
      snapshot: { status: { hostDescriptor: { installationId: 'install_c' } } },
      checkedAt: 1
    }) as unknown as RuntimeEnvironmentStatus
  const clickWith = async (hosts: [string, RuntimeEnvironmentStatus][]) => {
    vi.clearAllMocks()
    useAppStore.setState({ runtimeStatusByEnvironmentId: new Map(hosts) })
    await openOnOrcaHost('install_c', 'orca_session_id:chat_aaaaaaaa', 'Tech Lead')
    return {
      openedOn: vi.mocked(openOrchestrationDispatch).mock.calls.map((call) => call[2]),
      notices: vi.mocked(toast.info).mock.calls.length
    }
  }

  expect(await clickWith([['env_c', claiming()]])).toEqual({
    openedOn: [{ kind: 'environment', environmentId: 'env_c' }],
    notices: 0
  })
  const nothing = { openedOn: [], notices: 1 }
  expect(await clickWith([])).toEqual(nothing)
  expect(await clickWith([['env_c', claiming(false)]])).toEqual(nothing)
  expect(
    await clickWith([
      ['env_a', claiming(false)],
      ['env_c', claiming()]
    ])
  ).toEqual(nothing)
})
