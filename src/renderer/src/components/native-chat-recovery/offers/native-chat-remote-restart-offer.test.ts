import { expect, it, vi } from 'vitest'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type * as HostOffer from './native-chat-restart-host-offer'
import { createRemoteRestartOfferLifecycle } from './native-chat-remote-restart-offer'

const taken = [
  {
    sessionId: 'a',
    workspaceId: 'example-workspace',
    agent: 'claude' as const,
    trigger: 'update' as const,
    latestPrompt: 'Example prompt',
    recordedAt: 1
  }
]
vi.mock('./native-chat-restart-host-offer', async (actual) => ({
  ...(await actual<typeof HostOffer>()),
  readRestartHostLaunchTaken: async () => taken
}))

function contact(epoch: number): RuntimeEnvironmentStatus {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: discovery reads only runtimeId and hostContactEpoch.
  return {
    status: { runtimeId: 'server-start' },
    hostContactEpoch: epoch
  } as RuntimeEnvironmentStatus
}

it("follows a server's launch once across reconnects and leaves its report to that follow", async () => {
  let answer: (followed: boolean) => void = () => {}
  const followHostLaunch = vi.fn(() => new Promise<boolean>((resolve) => (answer = resolve)))
  const read = vi.fn(async () => ({ candidates: taken, failed: [], available: true }))
  const requestDialog = vi.fn()
  const lifecycle = createRemoteRestartOfferLifecycle({
    target: { kind: 'environment', environmentId: 'example-server' },
    followHostLaunch,
    read,
    requestDialog,
    currentAction: () => 0
  })
  lifecycle.observeRuntimeStatus(contact(0))
  await vi.waitFor(() => expect(followHostLaunch).toHaveBeenCalledTimes(1))
  lifecycle.observeRuntimeStatus(contact(1))
  await Promise.resolve()
  answer(true)
  await vi.waitFor(() => expect(followHostLaunch).toHaveBeenCalledTimes(1))
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(followHostLaunch).toHaveBeenCalledTimes(1)
  expect(read).not.toHaveBeenCalled()
  expect(requestDialog).not.toHaveBeenCalled()
  lifecycle.dispose()
})

it('asks the server again when contact is lost during its follow, instead of reading mid-resume', async () => {
  const answers: ((followed: boolean) => void)[] = []
  const followHostLaunch = vi.fn(() => new Promise<boolean>((resolve) => answers.push(resolve)))
  const read = vi.fn(async () => ({ candidates: [], failed: [], available: true }))
  const lifecycle = createRemoteRestartOfferLifecycle({
    target: { kind: 'environment', environmentId: 'example-server' },
    followHostLaunch,
    read,
    requestDialog: () => {},
    currentAction: () => 0
  })
  lifecycle.observeRuntimeStatus(contact(0))
  await vi.waitFor(() => expect(followHostLaunch).toHaveBeenCalledTimes(1))
  lifecycle.observeRuntimeStatus(undefined)
  lifecycle.observeRuntimeStatus(contact(1))
  answers[0]?.(false)
  await vi.waitFor(() => expect(followHostLaunch).toHaveBeenCalledTimes(2))
  expect(read).not.toHaveBeenCalled()
  answers[1]?.(true)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(read).not.toHaveBeenCalled()
  lifecycle.dispose()
})
