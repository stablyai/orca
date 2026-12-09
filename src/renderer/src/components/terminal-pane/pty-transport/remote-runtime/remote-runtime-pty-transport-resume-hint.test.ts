import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { toRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import {
  createRemoteRuntimeTransportMocks,
  installFakeServerPaneHost
} from '../remote/remote-runtime-pty-transport-test-harness'
import type { MultiplexSubscriptionCallbacks } from '../remote/remote-runtime-pty-transport-stream-fixtures'
import type { PaneResumeHint } from '../../../../../../shared/agent-session/lifecycle/resume/pane-resume-hint'

vi.mock('@/store/index', () => ({ useAppStore: { getState: vi.fn() } }))
vi.mock('../../../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))
const advertised = vi.hoisted((): { value: boolean | null } => ({ value: true }))
vi.mock('@/runtime/rpc/compatibility/runtime-compatibility-cache', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readCachedRuntimeEnvironmentCapability: () => advertised.value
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

const HINT: PaneResumeHint = {
  agent: 'claude',
  providerSession: { key: 'session_id', id: 'saved-conversation' }
}

/** Each session.tabs.activate's intent and resume hint, as the host received them. */
function recordActivations(): { intent: unknown; resumeHint: unknown }[] {
  const seen: { intent: unknown; resumeHint: unknown }[] = []
  const answer = runtimeCall.getMockImplementation()!
  runtimeCall.mockImplementation(async (request: { method: string; params?: unknown }) => {
    if (request.method === 'session.tabs.activate') {
      const params: unknown = request.params
      seen.push({
        intent:
          params && typeof params === 'object' && 'intent' in params ? params.intent : undefined,
        resumeHint:
          params && typeof params === 'object' && 'resumeHint' in params
            ? params.resumeHint
            : undefined
      })
    }
    return answer(request)
  })
  return seen
}

async function openMirroredPane(): Promise<void> {
  const { createRemoteRuntimePtyTransport } = await import('./remote-runtime-pty-transport')
  const transport = createRemoteRuntimePtyTransport('env-1', {
    worktreeId: 'wt-1',
    tabId: 'web-terminal-host-tab-1',
    leafId: 'pane:1',
    resumeHintForUserOpen: () => HINT
  })
  onTestFinished(() => transport.destroy?.())
  transport.attach({
    existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'),
    cols: 80,
    rows: 24,
    callbacks: {}
  })
}

describe('a mirrored pane’s user open carries its saved conversation', () => {
  beforeEach(() => {
    resetRemoteRuntimeTransport()
    installFakeServerPaneHost(
      { runtimeCall, subscriptionSendBinary, emitSnapshot },
      () => subscriptionCallbacks
    )
  })

  it('sends the hint with the user activation to a host whose cached status advertises it', async () => {
    advertised.value = true
    const seen = recordActivations()
    await openMirroredPane()
    await vi.waitFor(() => expect(seen.some((call) => call.intent === 'user')).toBe(true))
    expect(seen.find((call) => call.intent === 'user')?.resumeHint).toEqual(HINT)
  })

  it('sends no hint to a host whose capabilities are not cached yet', async () => {
    advertised.value = null
    const seen = recordActivations()
    await openMirroredPane()
    await vi.waitFor(() => expect(seen.some((call) => call.intent === 'user')).toBe(true))
    expect(seen.every((call) => call.resumeHint === undefined)).toBe(true)
  })
})
