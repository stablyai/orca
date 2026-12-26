import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeClientEvent } from '../../../shared/remote-runtime/session-graph/runtime-client-events'
import {
  createPluginGitChangedForwarder,
  watchPluginGitChanged
} from './plugin-git-changed-forwarder'

const workspaceIds = new Map([
  ['repo1::/Users/dev/app', 'identity:wt2:local:inst-1'],
  ['repo1::/Users/dev/other', 'identity:wt2:local:inst-2']
])

type GitChangedEvent = Extract<RuntimeClientEvent, { type: 'gitStatusChanged' }>

function change(repoId: string, worktreeIds?: string[]): GitChangedEvent {
  return { type: 'gitStatusChanged', repoId, ...(worktreeIds ? { worktreeIds } : {}) }
}

function setup(options: { wants?: boolean; repoWorktreeIds?: string[] | null } = {}) {
  const emitted: { event: string; payload: unknown }[] = []
  const forwarder = createPluginGitChangedForwarder({
    events: {
      wantsEvent: () => options.wants ?? true,
      emitEvent: (event, payload) => emitted.push({ event, payload })
    },
    resolveWorkspaceId: (worktreeId) => workspaceIds.get(worktreeId) ?? null,
    ...(options.repoWorktreeIds !== undefined && {
      resolveRepoWorktreeIds: () => options.repoWorktreeIds ?? null
    })
  })
  return { forwarder, emitted }
}

describe('plugin-git-changed-forwarder', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('TC-003-1 正常：gitStatusChanged 映射为 workspace.gitChanged，带工作区与仓库，不带原始工作树 id', async () => {
    const { forwarder, emitted } = setup()
    forwarder.forward(change('repo1', ['repo1::/Users/dev/app']))
    await vi.advanceTimersByTimeAsync(300)
    expect(emitted).toEqual([
      {
        event: 'workspace.gitChanged',
        payload: { workspaceId: 'identity:wt2:local:inst-1', repoId: 'repo1' }
      }
    ])
    forwarder.dispose()
  })

  it('TC-003-2 边界：同一 repo 300ms 内的连续事件合并为一次发布', async () => {
    const { forwarder, emitted } = setup()
    forwarder.forward(change('repo1', ['repo1::/Users/dev/app']))
    await vi.advanceTimersByTimeAsync(100)
    forwarder.forward(change('repo1', ['repo1::/Users/dev/app']))
    await vi.advanceTimersByTimeAsync(100)
    forwarder.forward(change('repo1', ['repo1::/Users/dev/app']))
    await vi.advanceTimersByTimeAsync(300)
    expect(emitted).toHaveLength(1)
    forwarder.dispose()
  })

  it('TC-003-3 异常：工作区已不存在时跳过且不抛错', async () => {
    const { forwarder, emitted } = setup()
    expect(() => forwarder.forward(change('repo1', ['repo1::/Users/dev/gone']))).not.toThrow()
    await vi.advanceTimersByTimeAsync(300)
    expect(emitted).toEqual([])
    forwarder.dispose()
  })

  it('TC-003-4 边界：没有插件订阅时不排期，也不发布', async () => {
    const { forwarder, emitted } = setup({ wants: false })
    forwarder.forward(change('repo1', ['repo1::/Users/dev/app']))
    await vi.advanceTimersByTimeAsync(300)
    expect(emitted).toEqual([])
    forwarder.dispose()
  })

  it('TC-003-5 边界：事件未点名工作树且无可列出检出时不猜，不发布', async () => {
    const { forwarder, emitted } = setup()
    forwarder.forward(change('repo1'))
    await vi.advanceTimersByTimeAsync(300)
    expect(emitted).toEqual([])
    forwarder.dispose()
  })

  it('TC-003-7 边界：同一窗口内第二个检出的事件不能被丢弃（并集发布）', async () => {
    const { forwarder, emitted } = setup()
    forwarder.forward(change('repo1', ['repo1::/Users/dev/app']))
    await vi.advanceTimersByTimeAsync(100)
    forwarder.forward(change('repo1', ['repo1::/Users/dev/other']))
    await vi.advanceTimersByTimeAsync(300)
    expect(emitted.map((entry) => entry.payload)).toEqual([
      { workspaceId: 'identity:wt2:local:inst-1', repoId: 'repo1' },
      { workspaceId: 'identity:wt2:local:inst-2', repoId: 'repo1' }
    ])
    forwarder.dispose()
  })

  it('TC-003-8 正常：未点名工作树时通知该仓库已列出的全部检出', async () => {
    const { forwarder, emitted } = setup({
      repoWorktreeIds: ['repo1::/Users/dev/app', 'repo1::/Users/dev/other']
    })
    forwarder.forward(change('repo1'))
    await vi.advanceTimersByTimeAsync(300)
    expect(emitted.map((entry) => entry.payload)).toEqual([
      { workspaceId: 'identity:wt2:local:inst-1', repoId: 'repo1' },
      { workspaceId: 'identity:wt2:local:inst-2', repoId: 'repo1' }
    ])
    forwarder.dispose()
  })

  it('TC-003-9 边界：未点名事件与已点名事件落在同一窗口时合并为一次并集发布', async () => {
    const { forwarder, emitted } = setup({ repoWorktreeIds: ['repo1::/Users/dev/app'] })
    forwarder.forward(change('repo1', ['repo1::/Users/dev/other']))
    await vi.advanceTimersByTimeAsync(50)
    forwarder.forward(change('repo1'))
    await vi.advanceTimersByTimeAsync(300)
    expect(emitted).toHaveLength(2)
    forwarder.dispose()
  })

  it('TC-003-6 正常：订阅转发把 client 事件交给转发器，退订后停止', () => {
    const listeners: ((event: RuntimeClientEvent) => void)[] = []
    const emitEvent = vi.fn()
    const stop = watchPluginGitChanged({
      runtime: {
        onClientEvent: (next) => {
          listeners.push(next)
          return () => {
            listeners.splice(listeners.indexOf(next), 1)
          }
        }
      },
      events: { wantsEvent: () => true, emitEvent },
      resolveWorkspaceId: (worktreeId) => workspaceIds.get(worktreeId) ?? null
    })
    listeners[0]?.(change('repo1', ['repo1::/Users/dev/app']))
    void vi.advanceTimersByTime(300)
    expect(emitEvent).toHaveBeenCalledTimes(1)
    stop()
    expect(listeners).toEqual([])
  })
})
