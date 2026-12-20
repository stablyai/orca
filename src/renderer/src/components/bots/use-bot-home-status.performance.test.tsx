// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as worktreeActivityStatus from '@/components/sidebar/workspace-card/activity/use-worktree-activity-status'
import { useAppStore } from '@/store'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { WorktreeStatus } from '../../../../shared/worktree/row-display/worktree-status-rollup'
import { useBotHomeStatus } from './use-bot-home-status'

const BOT = { id: 'ada', hostId: 'local' as const }
const HOME_WORKSPACE_ID = folderWorkspaceKey('fw-ada')
const INITIAL_PERSISTED_UI_READY = useAppStore.getState().persistedUIReady

function homeEntry(sessionId: string, state: AgentStatusEntry['state']): AgentStatusEntry {
  const paneKey = chatPaneKey(sessionId)
  const now = Date.now()
  return {
    paneKey,
    tabId: sessionId,
    worktreeId: HOME_WORKSPACE_ID,
    agentType: 'claude',
    state,
    prompt: '',
    updatedAt: now,
    stateStartedAt: now,
    stateHistory: []
  }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  useAppStore.setState({
    agentStatusByPaneKey: acceptedAgentStatuses([]),
    persistedUIReady: INITIAL_PERSISTED_UI_READY
  })
})

describe('useBotHomeStatus', () => {
  it('evaluates title activity status once per unrelated store update', () => {
    function Probe(): null {
      useBotHomeStatus(BOT, HOME_WORKSPACE_ID, { skipHostReads: true })
      return null
    }

    render(<Probe />)
    const titleSpy = vi.spyOn(worktreeActivityStatus, 'selectWorktreeTitleActivityStatus')

    act(() => {
      useAppStore.setState({ persistedUIReady: !INITIAL_PERSISTED_UI_READY })
    })
    expect(titleSpy).toHaveBeenCalledTimes(1)
  })

  it('skips rerenders when home entries change without changing status', () => {
    let renders = 0
    let latest: WorktreeStatus = 'inactive'

    function Probe(): null {
      renders += 1
      latest = useBotHomeStatus(BOT, HOME_WORKSPACE_ID, { skipHostReads: true })
      return null
    }

    render(<Probe />)
    expect(latest).toBe('inactive')

    const firstWorking = homeEntry('chat-1', 'working')
    act(() => {
      useAppStore.setState({
        agentStatusByPaneKey: acceptedAgentStatuses([[firstWorking.paneKey, firstWorking]])
      })
    })
    expect(latest).toBe('working')
    const rendersWhileWorking = renders

    const secondWorking = homeEntry('chat-2', 'working')
    act(() => {
      useAppStore.setState({
        agentStatusByPaneKey: acceptedAgentStatuses([
          [firstWorking.paneKey, firstWorking],
          [secondWorking.paneKey, secondWorking]
        ])
      })
    })
    expect(latest).toBe('working')
    expect(renders).toBe(rendersWhileWorking)

    const asking = homeEntry('chat-2', 'blocked')
    act(() => {
      useAppStore.setState({
        agentStatusByPaneKey: acceptedAgentStatuses([
          [firstWorking.paneKey, firstWorking],
          [asking.paneKey, asking]
        ])
      })
    })
    expect(latest).toBe('permission')
    expect(renders).toBe(rendersWhileWorking + 1)

    act(() => {
      useAppStore.setState({ agentStatusByPaneKey: acceptedAgentStatuses([]) })
    })
    expect(latest).toBe('inactive')
  })
})
