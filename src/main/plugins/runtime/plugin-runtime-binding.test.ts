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
