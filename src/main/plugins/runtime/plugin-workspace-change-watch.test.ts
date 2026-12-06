import { afterEach, describe, expect, it, vi } from 'vitest'
import { workspaceChangedPayloadSchema } from '../../../shared/plugins/events/plugin-events'
import { watchPluginWorkspaceContext } from './plugin-runtime-binding'
import type { PluginRuntimeDelegate } from '../workers/host-api/plugin-host-service-bindings'

describe('watchPluginWorkspaceContext active terminal', () => {
  afterEach(() => vi.useRealTimers())

  it('emits workspace.changed once per tab switch, with the new activeTerminalId', async () => {
    vi.useFakeTimers()
    let activeTerminal: { tabId: string; leafId: string } | undefined = {
      tabId: 'tab1',
      leafId: 'leaf1'
    }
    const delegate: PluginRuntimeDelegate = {
      sendTerminal: async () => ({ accepted: true }),
      dispatchPluginNotification: async () => ({ delivered: true }),
      resolveActiveWorktreeContext: async () => ({
        worktreeId: 'wt1',
        path: '/wt1',
        branch: 'main',
        displayName: 'wt1',
        ...(activeTerminal ? { activeTerminal } : {})
      }),
      listTerminals: async () => ({
        terminals: [
          { handle: 'term_a', title: 'a', tabId: 'tab1', leafId: 'leaf1' },
          { handle: 'term_b', title: 'b', tabId: 'tab2', leafId: 'leaf1' }
        ]
      })
    }
    const emitted: unknown[] = []
    let sessionWritten = (): void => {}
    watchPluginWorkspaceContext({
      delegate,
      events: {
        emitEvent: (_event, payload) => emitted.push(payload),
        wantsEvent: () => true
      },
      onSessionWritten: (listener) => {
        sessionWritten = listener
        return () => {}
      },
      onStateWritten: () => () => {},
      delayMs: 1
    })
    const settle = async (): Promise<void> => {
      sessionWritten()
      await vi.advanceTimersByTimeAsync(5)
    }
    const activeIds = (): (string | undefined)[] =>
      emitted.map(
        (payload) => workspaceChangedPayloadSchema.parse(payload).context?.activeTerminalId
      )

    await settle()
    await settle()
    expect(activeIds()).toEqual(['term_a'])

    activeTerminal = { tabId: 'tab2', leafId: 'leaf1' }
    await settle()
    expect(activeIds()).toEqual(['term_a', 'term_b'])

    activeTerminal = undefined
    await settle()
    expect(activeIds()).toEqual(['term_a', 'term_b', undefined])
  })

  it('drops a read that resolves after a newer check started', async () => {
    vi.useFakeTimers()
    let activeTab = 'tab1'
    const releases: (() => void)[] = []
    const delegate: PluginRuntimeDelegate = {
      sendTerminal: async () => ({ accepted: true }),
      dispatchPluginNotification: async () => ({ delivered: true }),
      resolveActiveWorktreeContext: async () => {
        const tabId = activeTab
        await new Promise<void>((resolve) => releases.push(resolve))
        return {
          worktreeId: 'wt1',
          path: '/wt1',
          branch: 'main',
          displayName: 'wt1',
          activeTerminal: { tabId, leafId: 'leaf1' }
        }
      },
      listTerminals: async () => ({
        terminals: [
          { handle: 'term_a', title: 'a', tabId: 'tab1', leafId: 'leaf1' },
          { handle: 'term_b', title: 'b', tabId: 'tab2', leafId: 'leaf1' }
        ]
      })
    }
    const emitted: unknown[] = []
    let sessionWritten = (): void => {}
    watchPluginWorkspaceContext({
      delegate,
      events: {
        emitEvent: (_event, payload) => emitted.push(payload),
        wantsEvent: () => true
      },
      onSessionWritten: (listener) => {
        sessionWritten = listener
        return () => {}
      },
      onStateWritten: () => () => {},
      delayMs: 1
    })
    const activeIds = (): (string | undefined)[] =>
      emitted.map(
        (payload) => workspaceChangedPayloadSchema.parse(payload).context?.activeTerminalId
      )

    sessionWritten()
    await vi.advanceTimersByTimeAsync(5)
    activeTab = 'tab2'
    sessionWritten()
    await vi.advanceTimersByTimeAsync(5)
    expect(releases).toHaveLength(2)
    releases[1]()
    await vi.advanceTimersByTimeAsync(0)
    releases[0]()
    await vi.advanceTimersByTimeAsync(0)
    expect(activeIds()).toEqual(['term_b'])

    sessionWritten()
    await vi.advanceTimersByTimeAsync(5)
    releases[2]()
    await vi.advanceTimersByTimeAsync(0)
    expect(activeIds()).toEqual(['term_b'])
  })

  it('emits the first completed read while writes keep arriving', async () => {
    vi.useFakeTimers()
    let activeTab = 'tab1'
    const releases: (() => void)[] = []
    const delegate: PluginRuntimeDelegate = {
      sendTerminal: async () => ({ accepted: true }),
      dispatchPluginNotification: async () => ({ delivered: true }),
      resolveActiveWorktreeContext: async () => {
        const tabId = activeTab
        await new Promise<void>((resolve) => releases.push(resolve))
        return {
          worktreeId: 'wt1',
          path: '/wt1',
          branch: 'main',
          displayName: 'wt1',
          activeTerminal: { tabId, leafId: 'leaf1' }
        }
      },
      listTerminals: async () => ({
        terminals: [
          { handle: 'term_a', title: 'a', tabId: 'tab1', leafId: 'leaf1' },
          { handle: 'term_b', title: 'b', tabId: 'tab2', leafId: 'leaf1' }
        ]
      })
    }
    const emitted: unknown[] = []
    let sessionWritten = (): void => {}
    watchPluginWorkspaceContext({
      delegate,
      events: {
        emitEvent: (_event, payload) => emitted.push(payload),
        wantsEvent: () => true
      },
      onSessionWritten: (listener) => {
        sessionWritten = listener
        return () => {}
      },
      onStateWritten: () => () => {},
      delayMs: 1
    })
    const activeIds = (): (string | undefined)[] =>
      emitted.map(
        (payload) => workspaceChangedPayloadSchema.parse(payload).context?.activeTerminalId
      )

    sessionWritten()
    await vi.advanceTimersByTimeAsync(5)
    activeTab = 'tab2'
    sessionWritten()
    await vi.advanceTimersByTimeAsync(5)
    expect(releases).toHaveLength(2)
    releases[0]()
    await vi.advanceTimersByTimeAsync(0)
    expect(activeIds()).toEqual(['term_a'])

    releases[1]()
    await vi.advanceTimersByTimeAsync(0)
    expect(activeIds()).toEqual(['term_a', 'term_b'])
  })
})
