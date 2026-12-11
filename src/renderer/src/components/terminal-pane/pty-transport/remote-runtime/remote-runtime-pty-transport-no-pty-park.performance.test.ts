import { beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { createRemoteRuntimeTransportMocks } from '../remote/remote-runtime-pty-transport-test-harness'
import type { MultiplexSubscriptionCallbacks } from '../remote/remote-runtime-pty-transport-stream-fixtures'
import {
  installNoPtyHost,
  openMirroredPane,
  settle,
  warmTransportImport
} from '../remote/remote-runtime-no-pty-host-fixture'
import { REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS } from './recovery/remote-runtime-pty-recovery-limits'

// Perf contract (PR #64452): a pane whose host terminal has no PTY re-attached on every worktree
// republish, holding host PTY-wait slots and starving healthy panes. A parked pane must send the
// host nothing until the publish carries new evidence; reverting the publish gate fails these.

vi.mock('@/store/index', () => ({ useAppStore: { getState: vi.fn() } }))
vi.mock('../../../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: false
}))

let subscriptionCallbacks: MultiplexSubscriptionCallbacks = null
let resolvedPaneHandle = 'terminal-1'
const { runtimeCall, subscriptionSendBinary, emitSnapshot, resetRemoteRuntimeTransport } =
  createRemoteRuntimeTransportMocks({
    getCallbacks: () => subscriptionCallbacks,
    setCallbacks: (callbacks) => {
      subscriptionCallbacks = callbacks
    },
    getResolvedPaneHandle: () => resolvedPaneHandle,
    setResolvedPaneHandle: (handle) => {
      resolvedPaneHandle = handle
    }
  })

let fake: ReturnType<typeof installNoPtyHost>

async function openParkedPane() {
  const pane = await openMirroredPane()
  onTestFinished(() => pane.transport.destroy?.())
  vi.useFakeTimers()
  onTestFinished(() => {
    vi.useRealTimers()
  })
  fake.host.pty = false
  subscriptionCallbacks?.onClose?.()
  await settle(1_000)
  expect(pane.transport.getRecoveryState?.()).toMatchObject({ waitReason: 'no-pty' })
  return pane
}

async function republish(times: number): Promise<number> {
  const before = fake.workSent()
  for (let i = 0; i < times; i += 1) {
    await fake.publish()
  }
  return fake.workSent() - before
}

describe('perf contract: a parked no-PTY pane ignores republishes without new evidence', () => {
  beforeAll(warmTransportImport, 120_000)

  beforeEach(() => {
    resetRemoteRuntimeTransport()
    fake = installNoPtyHost(
      { runtimeCall, subscriptionSendBinary, emitSnapshot },
      () => subscriptionCallbacks
    )
  })

  it('sends nothing for 20 unchanged republishes while parked', async () => {
    await openParkedPane()
    expect(await republish(20)).toBe(0)
  })

  it('sends nothing for 10 unchanged republishes after the automatic window ends', async () => {
    await openParkedPane()
    await settle(REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS)
    expect(await republish(10)).toBe(0)
  })

  it('sends nothing for 10 republishes of the incarnation a refused probe already tried', async () => {
    const pane = await openParkedPane()
    await settle(REMOTE_RUNTIME_AUTO_RECOVERY_TIMEOUT_MS)
    fake.host.incarnationId = 'inc-2'
    expect(await republish(1)).toBe(1)
    await settle(100)
    expect(pane.transport.getRecoveryState?.()).toMatchObject({ waitReason: 'no-pty' })
    expect(await republish(10)).toBe(0)
  })
})
