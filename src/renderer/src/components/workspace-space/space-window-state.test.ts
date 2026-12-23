import { expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { makeAgentStatusEntry } from '@/runtime/sync-runtime-graph/testing/sync-runtime-graph-test-harness'
import {
  fromSpaceWindowMessage,
  isSpaceWindowMessage,
  pickSpaceWindowState,
  toSpaceWindowMessage
} from './space-window-state'

// IPC rejects anything structuredClone rejects, and then Space opens without settings, repos or worktrees.
it('sends a Space window state that survives IPC cloning while agent statuses have listeners', () => {
  const row = makeAgentStatusEntry()
  useAppStore.setState({ agentStatusByPaneKey: acceptedAgentStatuses([[row.paneKey, row]]) })
  // Subscribe like a mounted row does; the store holds its own instance, not the one passed in.
  const unsubscribe = useAppStore.getState().agentStatusByPaneKey.subscribe(row.paneKey, () => {})

  const received = structuredClone(
    toSpaceWindowMessage(pickSpaceWindowState(useAppStore.getState()))
  )

  expect(isSpaceWindowMessage(received)).toBe(true)
  expect(Array.from(fromSpaceWindowMessage(received).agentStatusByPaneKey.entries())).toEqual([
    [row.paneKey, row]
  ])
  unsubscribe()
})
