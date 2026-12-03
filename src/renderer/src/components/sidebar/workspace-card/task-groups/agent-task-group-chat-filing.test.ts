import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StructuredAgentLaunchSettlement } from '@/lib/agent-session/launch/continuation/structured-agent-launch-settlement'
import type { AgentTabLaunchOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab-host-agents'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'

type Tab = { id: string; contentType: string; entityId?: string }

const store = vi.hoisted(() => {
  const listeners = new Set<(state: unknown) => void>()
  const noTabs: Record<string, Tab[]> = {}
  const noneAssigned: string[] = []
  const store = {
    state: {
      unifiedTabsByWorktree: noTabs,
      assigned: noneAssigned,
      assignTabToAgentTaskGroup: (_workspaceKey: string, tabId: string, _groupId: string) => {
        store.state.assigned.push(tabId)
      }
    },
    openTab(worktreeId: string, tab: Tab) {
      const tabs = store.state.unifiedTabsByWorktree
      store.state = {
        ...store.state,
        unifiedTabsByWorktree: { ...tabs, [worktreeId]: [...(tabs[worktreeId] ?? []), tab] }
      }
      for (const listener of listeners) {
        listener(store.state)
      }
    },
    subscribe(listener: (state: unknown) => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    reset() {
      listeners.clear()
      store.state = { ...store.state, unifiedTabsByWorktree: {}, assigned: [] }
    }
  }
  return store
})

vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => store.state, subscribe: store.subscribe }
}))
vi.mock('@/store/slices/ui/agent-task-group-source', () => ({
  selectWorkspaceAgentTaskGroups: () => undefined
}))
vi.mock('./agent-task-group-workspace-key', () => ({ canBrowseTaskGroupFolder: () => true }))

const { fileLaunchInTaskGroup } = await import('./agent-task-group-chat-filing')

const WORKTREE = 'repo::/work/app'

function deferred(): {
  settlement: Promise<StructuredAgentLaunchSettlement>
  settle: (value: StructuredAgentLaunchSettlement) => void
} {
  let settle: (value: StructuredAgentLaunchSettlement) => void = () => {}
  const settlement = new Promise<StructuredAgentLaunchSettlement>((resolve) => {
    settle = resolve
  })
  return { settlement, settle }
}

/** A launch that waits for its host: nothing is known until its settlement says what opened. */
function waitingLaunch(
  settlement: Promise<StructuredAgentLaunchSettlement>
): AgentTabLaunchOutcome {
  return {
    surface: { kind: 'host-published' },
    pasteDraftAfterLaunch: false,
    structuredSettlement: settlement
  }
}

function file(outcome: AgentTabLaunchOutcome): void {
  fileLaunchInTaskGroup({
    outcome,
    worktreeId: WORKTREE,
    workspaceKey: composeWorktreeHostIdentity('local', WORKTREE),
    groupId: 'g1'
  })
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('fileLaunchInTaskGroup', () => {
  beforeEach(() => store.reset())

  it('files the terminal a waiting launch reports, not a tab that opened first', async () => {
    const launch = deferred()
    file(waitingLaunch(launch.settlement))

    store.openTab(WORKTREE, { id: 'unrelated', contentType: 'terminal' })
    store.openTab(WORKTREE, { id: 'launched', contentType: 'terminal' })
    launch.settle({ kind: 'terminal', tabId: 'launched' })
    await flush()

    expect(store.state.assigned).toEqual(['launched'])
  })

  it('files each of two waiting launches under its own tab when they finish in reverse order', async () => {
    const first = deferred()
    const second = deferred()
    file(waitingLaunch(first.settlement))
    file(waitingLaunch(second.settlement))

    store.openTab(WORKTREE, { id: 'second-tab', contentType: 'terminal' })
    second.settle({ kind: 'terminal', tabId: 'second-tab' })
    await flush()
    store.openTab(WORKTREE, { id: 'first-tab', contentType: 'terminal' })
    first.settle({ kind: 'terminal', tabId: 'first-tab' })
    await flush()

    expect(store.state.assigned).toEqual(['second-tab', 'first-tab'])
  })

  it('files a host-published chat by its session, ignoring an unrelated tab that opened first', async () => {
    const launch = deferred()
    file(waitingLaunch(launch.settlement))

    store.openTab(WORKTREE, { id: 'unrelated', contentType: 'terminal' })
    launch.settle({ kind: 'structured', sessionId: 's1' })
    await flush()
    store.openTab(WORKTREE, { id: 'chat-tab', contentType: 'agent-session', entityId: 's1' })

    expect(store.state.assigned).not.toContain('unrelated')
    expect(store.state.assigned).toContain('chat-tab')
  })

  it('files nothing when a terminal opened without reporting its tab', async () => {
    const launch = deferred()
    file(waitingLaunch(launch.settlement))

    store.openTab(WORKTREE, { id: 'unrelated', contentType: 'terminal' })
    launch.settle({ kind: 'terminal' })
    await flush()

    expect(store.state.assigned).toEqual([])
  })
})
