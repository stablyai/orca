import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StructuredAgentLaunchSettlement } from '@/lib/agent-session/launch/continuation/structured-agent-launch-settlement'
import type { AgentTabLaunchOutcome } from '@/lib/agent-session/launch/new-tab/launch-agent-in-new-tab-host-agents'
import type { AgentTerminalLaunchCompletion } from '@/lib/agent-session/launch/structured-agent-session-launch-admission'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'

type Tab = { id: string; contentType: string; entityId?: string }

const store = vi.hoisted(() => {
  const listeners = new Set<(state: unknown) => void>()
  const noTabs: Record<string, Tab[]> = {}
  const noneAssigned: string[] = []
  const noMembers: Record<string, string> = {}
  const store = {
    state: {
      unifiedTabsByWorktree: noTabs,
      assigned: noneAssigned,
      /** Each tab's group, as the workspace's task group set records it. */
      groupIdByTabId: noMembers,
      assignTabToAgentTaskGroup: (_workspaceKey: string, tabId: string, groupId: string) => {
        store.state.assigned.push(tabId)
        store.state.groupIdByTabId = { ...store.state.groupIdByTabId, [tabId]: groupId }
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
      store.state = { ...store.state, unifiedTabsByWorktree: {}, assigned: [], groupIdByTabId: {} }
    }
  }
  return store
})

vi.mock('@/store/index', () => ({
  useAppStore: { getState: () => store.state, subscribe: store.subscribe }
}))
vi.mock('@/store/slices/ui/agent-task-group-source', () => ({
  selectWorkspaceAgentTaskGroups: () => ({ groups: [], groupIdByTabId: store.state.groupIdByTabId })
}))
vi.mock('./agent-task-group-workspace-key', () => ({ canBrowseTaskGroupFolder: () => true }))

const { fileLaunchInTaskGroup, taskGroupFolderLaunchArgs } =
  await import('./agent-task-group-chat-filing')
const { structuredAgentSessionTabId } =
  await import('../../../../../../shared/agent-session/view/structured-agent-session-projection')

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

function file(outcome: AgentTabLaunchOutcome, groupId = 'g1'): void {
  fileLaunchInTaskGroup({
    outcome,
    worktreeId: WORKTREE,
    workspaceKey: composeWorktreeHostIdentity('local', WORKTREE),
    groupId
  })
}

/** The user files a tab under another group while its launch is still settling. */
function moveByUser(tabId: string, groupId: string): void {
  store.state.groupIdByTabId = { ...store.state.groupIdByTabId, [tabId]: groupId }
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
    file(waitingLaunch(first.settlement), 'g1')
    file(waitingLaunch(second.settlement), 'g2')

    store.openTab(WORKTREE, { id: 'second-tab', contentType: 'terminal' })
    second.settle({ kind: 'terminal', tabId: 'second-tab' })
    await flush()
    store.openTab(WORKTREE, { id: 'first-tab', contentType: 'terminal' })
    first.settle({ kind: 'terminal', tabId: 'first-tab' })
    await flush()

    expect(store.state.assigned).toEqual(['second-tab', 'first-tab'])
    expect(store.state.groupIdByTabId).toEqual({ 'second-tab': 'g2', 'first-tab': 'g1' })
  })

  it('keeps a launched terminal in the group the user moved it to before its launch settled', async () => {
    const launch = deferred()
    file(waitingLaunch(launch.settlement))

    store.openTab(WORKTREE, { id: 'launched', contentType: 'terminal' })
    moveByUser('launched', 'g2')
    launch.settle({ kind: 'terminal', tabId: 'launched' })
    await flush()

    expect(store.state.groupIdByTabId).toEqual({ launched: 'g2' })
  })

  it('keeps a launched chat in the group the user moved it to before its launch settled', async () => {
    const launch = deferred()
    file(waitingLaunch(launch.settlement))

    const chatTab = structuredAgentSessionTabId('s1')
    store.openTab(WORKTREE, { id: chatTab, contentType: 'agent-session', entityId: 's1' })
    moveByUser(chatTab, 'g2')
    launch.settle({ kind: 'structured', sessionId: 's1' })
    await flush()

    expect(store.state.groupIdByTabId).toEqual({ [chatTab]: 'g2' })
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

  it('keeps a host-reported terminal in the group the user moved it to while its completion waited', async () => {
    let complete: (done: AgentTerminalLaunchCompletion) => void = () => {}
    const terminalCompletion = new Promise<AgentTerminalLaunchCompletion>((resolve) => {
      complete = resolve
    })
    file({ surface: { kind: 'host-published' }, pasteDraftAfterLaunch: false, terminalCompletion })

    // The host publishes the terminal, but completion still waits on prompt delivery.
    store.openTab(WORKTREE, { id: 'host-terminal', contentType: 'terminal' })
    moveByUser('host-terminal', 'g2')
    complete({ outcome: { status: 'created' }, tabId: 'host-terminal' })
    await flush()

    expect(store.state.groupIdByTabId).toEqual({ 'host-terminal': 'g2' })
    expect(store.state.assigned).toEqual([])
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

describe('a group folder at launch', () => {
  it('starts the conversation in a folder inside the workspace', () => {
    expect(taskGroupFolderLaunchArgs('/work/app/stage4', 'local', '/work/app')).toEqual({
      chatLaunchDirectory: '/work/app/stage4'
    })
  })

  it.each([
    ['outside the workspace', '/work/other', '/work/app'],
    ['a sibling sharing its prefix', '/work/app-old/stage4', '/work/app'],
    ['the root itself', '/work/app', '/work/app'],
    ['unknown root', '/work/app/stage4', null]
  ])('starts at the workspace root for a stored folder %s', (_case, folder, root) => {
    expect(taskGroupFolderLaunchArgs(folder, 'local', root)).toEqual({})
  })
})
