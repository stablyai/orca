import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'

const initial = useAppStore.getState()
const marks = { acknowledged: 200, clearedAt: 300, manualUnread: 100 }

afterEach(() => useAppStore.setState(initial, true))

function seedAndRemove(paneKey: string, hasRow: boolean): void {
  if (hasRow) {
    useAppStore
      .getState()
      .setAgentStatus(
        paneKey,
        { state: 'done', prompt: 'Finished', agentType: 'codex' },
        undefined,
        { updatedAt: 150, turnStartedAt: 100 },
        { tabId: 'closed-tab', worktreeId: 'removed-workspace' }
      )
    expect(useAppStore.getState().agentStatusByPaneKey.has(paneKey)).toBe(true)
  }
  useAppStore.setState({
    acknowledgedAgentsByPaneKey: { [paneKey]: marks.acknowledged },
    activityClearedAtByPaneKey: { [paneKey]: marks.clearedAt },
    manuallyUnreadTurnsByPaneKey: { [paneKey]: marks.manualUnread }
  })
  useAppStore.getState().removeAgentStatus(paneKey)
  expect(useAppStore.getState().agentStatusByPaneKey.has(paneKey)).toBe(false)
}

it.each([false, true])(
  'keeps retained chat marks through transient removal with a row: %s',
  (hasRow) => {
    const paneKey = chatPaneKey('retained-chat')
    seedAndRemove(paneKey, hasRow)

    const state = useAppStore.getState()
    expect(state.acknowledgedAgentsByPaneKey).toEqual({ [paneKey]: marks.acknowledged })
    expect(state.activityClearedAtByPaneKey).toEqual({ [paneKey]: marks.clearedAt })
    expect(state.manuallyUnreadTurnsByPaneKey).toEqual({ [paneKey]: marks.manualUnread })
  }
)

it('drops terminal pane marks with their status row', () => {
  seedAndRemove(makePaneKey('terminal-tab', '11111111-1111-4111-8111-111111111111'), true)

  const state = useAppStore.getState()
  expect(state.acknowledgedAgentsByPaneKey).toEqual({})
  expect(state.activityClearedAtByPaneKey).toEqual({})
  expect(state.manuallyUnreadTurnsByPaneKey).toEqual({})
})
