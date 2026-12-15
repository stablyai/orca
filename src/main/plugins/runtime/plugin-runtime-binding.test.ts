import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PluginEventName } from '../../../shared/plugins/contributions/plugin-event-contribution'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { PLUGIN_EVENT_PAYLOAD_SCHEMAS } from '../../../shared/plugins/events/plugin-events'
import type { WindowWorkspaceRef } from '../../../shared/window-ownership/window-claims'
import type { PluginRuntimeDelegate } from '../workers/host-api/plugin-host-service-bindings'
import { pluginRuntimeDelegate, watchPluginWorkspaceContext } from './plugin-runtime-binding'

type Context = Awaited<ReturnType<PluginRuntimeDelegate['resolveActiveWorktreeContext']>>

function context(worktreeId: string, displayName: string): NonNullable<Context> {
  return { worktreeId, path: `/repos/${worktreeId}`, branch: 'main', displayName }
}

function delegateOf(byWindow: Map<string | null, Context>): PluginRuntimeDelegate {
  return {
    resolveActiveWorktreeContext: async (windowKey) => byWindow.get(windowKey ?? null) ?? null,
    listTerminals: async () => ({ terminals: [] }),
    sendTerminal: async () => ({ accepted: false }),
    dispatchPluginNotification: async () => ({ delivered: false })
  }
}

describe('pluginRuntimeDelegate', () => {
  it("answers a secondary window with that window's active workspace", async () => {
    const resolve = vi.fn(async (workspace?: { workspaceKey: string } | null) =>
      workspace === undefined ? context('wt-a', 'A') : workspace && context('wt-b', 'B')
    )
    const runtime = {
      resolveActiveWorktreeContext: resolve,
      windowOwnership: {
        activeWorkspaceOf: (windowKey: string): WindowWorkspaceRef | null =>
          windowKey === 'window-b'
            ? { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'wt-b' }
            : null
      },
      listTerminals: async () => ({ terminals: [] }),
      sendTerminal: async () => ({ accepted: false }),
      dispatchPluginNotification: async () => ({ delivered: false }),
      listAgentTasksByPaneKey: () => ({})
    }
    const delegate = pluginRuntimeDelegate(
      runtime,
      () => [],
      undefined,
      (id) => (id === 7 ? 'window-b' : null)
    )

    expect((await delegate.resolveActiveWorktreeContext())?.displayName).toBe('A')
    expect((await delegate.resolveActiveWorktreeContext('window-b'))?.displayName).toBe('B')
    expect(resolve).toHaveBeenLastCalledWith({
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceKey: 'wt-b'
    })
    // A window that shows no workspace answers none, never the main window's.
    expect(await delegate.resolveActiveWorktreeContext('window-empty')).toBeNull()
    expect(resolve).toHaveBeenLastCalledWith(null)
    expect(delegate.frameWindowOf?.(7)).toBe('window-b')
  })
})

describe('watchPluginWorkspaceContext', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  function watch(byWindow: Map<string | null, Context>, listening: Set<string>) {
    const emitted: { window: string | null | undefined; name: string | undefined }[] = []
    let writeSession = (): void => {}
    let changeWindows = (): void => {}
    const stop = watchPluginWorkspaceContext({
      delegate: delegateOf(byWindow),
      events: {
        wantsEvent: (event: PluginEventName) => event === 'workspace.changed',
        listeningWindows: () => listening,
        emitEvent: (_event, payload, window) => {
          const { context: change } =
            PLUGIN_EVENT_PAYLOAD_SCHEMAS['workspace.changed'].parse(payload)
          emitted.push({ window, name: change?.displayName })
        }
      },
      onSessionWritten: (listener) => {
        writeSession = listener
        return () => {}
      },
      onStateWritten: () => () => {},
      onWindowsChanged: (listener) => {
        changeWindows = listener
        return () => {}
      },
      delayMs: 10
    })
    return {
      emitted,
      stop,
      writeSession: () => writeSession(),
      changeWindows: () => changeWindows()
    }
  }

  it("sends main's workspace to main and each listening window its own", async () => {
    vi.useFakeTimers()
    const byWindow = new Map<string | null, Context>([
      [null, context('wt-a', 'A')],
      ['window-b', context('wt-b', 'B')]
    ])
    const watcher = watch(byWindow, new Set(['window-b']))

    watcher.writeSession()
    await vi.advanceTimersByTimeAsync(10)
    expect(watcher.emitted).toEqual([
      { window: null, name: 'A' },
      { window: 'window-b', name: 'B' }
    ])

    // Main moving to another workspace leaves the secondary window's panels where they are.
    byWindow.set(null, context('wt-c', 'C'))
    watcher.writeSession()
    await vi.advanceTimersByTimeAsync(10)
    expect(watcher.emitted.slice(2)).toEqual([{ window: null, name: 'C' }])

    // A secondary window switching workspace writes no session; its view change still reports.
    byWindow.set('window-b', context('wt-d', 'D'))
    watcher.changeWindows()
    await vi.advanceTimersByTimeAsync(10)
    expect(watcher.emitted.slice(3)).toEqual([{ window: 'window-b', name: 'D' }])
    watcher.stop()
  })
})

describe('watchPluginWorkspaceContext ordering', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  function watchWith(
    resolve: PluginRuntimeDelegate['resolveActiveWorktreeContext'],
    subscriptions: () => number = () => 0
  ) {
    const emitted: (string | undefined)[] = []
    let changeWindows = (): void => {}
    watchPluginWorkspaceContext({
      delegate: { ...delegateOf(new Map()), resolveActiveWorktreeContext: resolve },
      events: {
        wantsEvent: (event: PluginEventName) => event === 'workspace.changed',
        listeningWindows: () => new Set(['window-b']),
        subscriptionCount: subscriptions,
        emitEvent: (_event, payload, window) => {
          if (window === 'window-b') {
            const { context: change } =
              PLUGIN_EVENT_PAYLOAD_SCHEMAS['workspace.changed'].parse(payload)
            emitted.push(change?.displayName)
          }
        }
      },
      onSessionWritten: () => () => {},
      onStateWritten: () => () => {},
      onWindowsChanged: (listener) => {
        changeWindows = listener
        return () => {}
      },
      delayMs: 10
    })
    return { emitted, changeWindows: () => changeWindows() }
  }

  it('drops an older read that finishes after a newer one', async () => {
    vi.useFakeTimers()
    let shown = context('wt-b', 'B')
    const resolve = vi.fn(async (windowKey?: string) => {
      if (windowKey !== 'window-b') {
        return null
      }
      const answer = shown
      // The read of B is slow; the read of C that starts after it is fast.
      await new Promise((done) => setTimeout(done, answer.displayName === 'B' ? 50 : 1))
      return answer
    })
    const watcher = watchWith(resolve)

    watcher.changeWindows()
    await vi.advanceTimersByTimeAsync(10)
    shown = context('wt-c', 'C')
    watcher.changeWindows()
    await vi.advanceTimersByTimeAsync(100)

    expect(watcher.emitted).toEqual(['C'])
  })

  it('reports a context again after a panel subscribed with a replay', async () => {
    vi.useFakeTimers()
    let shown = context('wt-x', 'X')
    let subscriptions = 0
    const watcher = watchWith(
      async (windowKey) => (windowKey === 'window-b' ? shown : null),
      () => subscriptions
    )

    watcher.changeWindows()
    await vi.advanceTimersByTimeAsync(10)
    // A new panel subscribes while the window shows Y and gets Y from the bridge's replay; the
    // window then goes back to X before the debounced check runs.
    shown = context('wt-y', 'Y')
    subscriptions += 1
    shown = context('wt-x', 'X')
    watcher.changeWindows()
    await vi.advanceTimersByTimeAsync(10)

    expect(watcher.emitted).toEqual(['X', 'X'])
  })
})
