// PR #67610 (STA-27769) sent git.discoverCommitMessageModels on mount/scope change whenever a phone user
// merely read a Claude or Claude Agent Teams terminal chat without opening the model picker.
import { useLayoutEffect, type MutableRefObject } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createFakeRpcClient,
  flushBridge,
  rpcSuccess
} from '../../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { MobileNativeChatSessionOptionPickersProps } from './MobileNativeChatSessionOptionPickers'
import { useMobileNativeChatSessionOptionController } from './use-mobile-native-chat-session-option-controller'

const EMPTY_STRUCTURED = {
  snapshot: [],
  pendingId: null,
  setOption: async () => false,
  invokeAction: async () => false
}

const noopDispatch = async () => 'accepted' as const
const isChatView = () => true
const noopToggle = () => {}

type HarnessProps = {
  client: ReturnType<typeof createFakeRpcClient>
  agent: string | null
  hostId: string
  worktreeId: string
  activeSessionTabId: string | null
  resultRef?: MutableRefObject<MobileNativeChatSessionOptionPickersProps | null>
}

function ControllerHarness(props: HarnessProps) {
  const { nativeChatSessionOptions } = useMobileNativeChatSessionOptionController({
    client: props.client,
    activeChatStructured: false,
    activeSessionTabId: props.activeSessionTabId,
    agent: props.agent,
    dispatchCommand: noopDispatch,
    hostId: props.hostId,
    isTabChatView: isChatView,
    isWorking: false,
    structured: EMPTY_STRUCTURED,
    toggleTabChatView: noopToggle,
    worktreeId: props.worktreeId
  })
  const { resultRef } = props
  useLayoutEffect(() => {
    if (resultRef) {
      resultRef.current = nativeChatSessionOptions
    }
  }, [nativeChatSessionOptions, resultRef])
  return null
}

describe('useMobileNativeChatSessionOptionController model discovery perf contract', () => {
  let renderer: ReactTestRenderer | undefined

  afterEach(async () => {
    await act(async () => renderer?.unmount())
    renderer = undefined
    vi.useRealTimers()
  })

  it('defers Claude terminal model discovery until picker demand and reuses cache across reads', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)

    const client = createFakeRpcClient()
    const discoveryRequests = () =>
      client.requests.filter(({ method }) => method === 'git.discoverCommitMessageModels')
    const latest: MutableRefObject<MobileNativeChatSessionOptionPickersProps | null> = {
      current: null
    }

    // Read across multiple Claude and Claude Agent Teams terminal chats without opening the picker.
    await act(async () => {
      renderer = create(
        <ControllerHarness
          client={client}
          agent="claude"
          hostId="host-1"
          worktreeId="wt-1"
          activeSessionTabId="tab-1"
          resultRef={latest}
        />
      )
    })
    for (const next of [
      { agent: 'claude', worktreeId: 'wt-2', activeSessionTabId: 'tab-2' },
      { agent: 'claude-agent-teams', worktreeId: 'wt-3', activeSessionTabId: 'tab-3' },
      { agent: 'claude', worktreeId: 'wt-1', activeSessionTabId: 'tab-1' }
    ]) {
      await act(async () => {
        renderer!.update(
          <ControllerHarness client={client} hostId="host-1" {...next} resultRef={latest} />
        )
      })
    }

    expect(discoveryRequests()).toHaveLength(0)

    // Opening the model picker triggers a single host discovery request for the active worktree.
    await act(async () => {
      latest.current!.controller.optionSurface?.demandModelCatalog?.()
      await flushBridge()
    })
    expect(discoveryRequests()).toHaveLength(1)
    expect(discoveryRequests()[0]!.args[1]).toEqual({ worktree: 'id:wt-1', agentId: 'claude' })

    await act(async () => {
      discoveryRequests()[0]!.resolve(
        rpcSuccess('disc-1', {
          success: true,
          catalogOrigin: 'probe',
          models: [{ id: 'anthropic/claude-opus-4-6', label: 'Opus 4.6' }]
        })
      )
      await flushBridge()
    })

    // Reopening the picker or switching to Teams in the same worktree within TTL reuses the cache.
    await act(async () => {
      latest.current!.controller.optionSurface?.demandModelCatalog?.()
      renderer!.update(
        <ControllerHarness
          client={client}
          agent="claude-agent-teams"
          hostId="host-1"
          worktreeId="wt-1"
          activeSessionTabId="tab-1-teams"
          resultRef={latest}
        />
      )
      latest.current!.controller.optionSurface?.demandModelCatalog?.()
      await flushBridge()
    })
    expect(discoveryRequests()).toHaveLength(1)

    // Reading after TTL expiry sends nothing until the picker is explicitly opened again.
    await act(async () => {
      vi.advanceTimersByTime(61_000)
      renderer!.update(
        <ControllerHarness
          client={client}
          agent="claude"
          hostId="host-1"
          worktreeId="wt-1"
          activeSessionTabId="tab-1"
          resultRef={latest}
        />
      )
      await flushBridge()
    })
    expect(discoveryRequests()).toHaveLength(1)

    await act(async () => {
      latest.current!.controller.optionSurface?.demandModelCatalog?.()
      await flushBridge()
    })
    expect(discoveryRequests()).toHaveLength(2)
  })

  it('keeps eager mount discovery for authoritative unseeded catalogs like OMP', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)

    const client = createFakeRpcClient()
    const discoveryRequests = () =>
      client.requests.filter(({ method }) => method === 'git.discoverCommitMessageModels')

    await act(async () => {
      renderer = create(
        <ControllerHarness
          client={client}
          agent="omp"
          hostId="host-1"
          worktreeId="wt-omp"
          activeSessionTabId="tab-omp"
        />
      )
      await flushBridge()
    })

    expect(discoveryRequests()).toHaveLength(1)
    expect(discoveryRequests()[0]!.args[1]).toEqual({ worktree: 'id:wt-omp', agentId: 'omp' })
  })
})
