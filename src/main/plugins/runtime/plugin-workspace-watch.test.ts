import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PluginRuntimeDelegate } from '../workers/host-api/plugin-host-service-bindings'
import type { PluginTabRow } from '../workers/host-api/plugin-workspace-tabs'
import { watchPluginWorkspaceContext } from './plugin-runtime-binding'

afterEach(() => vi.useRealTimers())

describe('watchPluginWorkspaceContext tabs', () => {
  it('emits when the focused workspace reorders its tabs, and only then', async () => {
    vi.useFakeTimers()
    let rows: PluginTabRow[] = [
      { id: 'a', kind: 'terminal', title: 'a' },
      { id: 'b', kind: 'terminal', title: 'b' }
    ]
    let notifyTabs: (worktreeId: string | null) => void = () => {}
    const delegate: PluginRuntimeDelegate = {
      resolveActiveWorktreeContext: async () => ({
        worktreeId: 'wt',
        path: '/p',
        branch: 'main',
        displayName: 'wt'
      }),
      listTerminals: async () => ({ terminals: [] }),
      sendTerminal: async () => ({ accepted: false }),
      dispatchPluginNotification: async () => ({ delivered: false }),
      readWorkspaceTabRows: () => rows,
      onWorkspaceTabsChanged: (listener: (worktreeId: string | null) => void) => {
        notifyTabs = listener
        return () => {}
      }
    }
    const emitted: unknown[] = []
    watchPluginWorkspaceContext({
      delegate,
      events: { emitEvent: (_event, payload) => emitted.push(payload), wantsEvent: () => true },
      onSessionWritten: () => () => {},
      onStateWritten: () => () => {},
      delayMs: 10
    })
    const settle = async (): Promise<void> => {
      await vi.advanceTimersByTimeAsync(20)
    }

    notifyTabs('wt')
    await settle()
    expect(emitted).toHaveLength(1)

    notifyTabs('wt')
    await settle()
    expect(emitted).toHaveLength(1)

    notifyTabs('other')
    rows = [rows[1], rows[0]]
    await settle()
    expect(emitted).toHaveLength(1)

    notifyTabs('wt')
    await settle()
    expect(emitted).toHaveLength(2)
    expect(JSON.stringify(emitted[1])).toContain('"id":"b"')
  })
})
