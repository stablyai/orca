import { expect, it } from 'vitest'
import { AcceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { workerCloseDecision } from './cli-chat-resume-worker-guard'

const shell = '11111111-1111-4111-8111-111111111111'
const worker = '22222222-2222-4222-8222-222222222222'
const paneKey = `build:${worker}`
const task = { taskId: 'build', dispatchId: 'new' }

it('keeps a split tab with an inactive worker before its PTY attaches', () => {
  const state = {
    terminalLayoutsByTabId: {
      build: {
        root: {
          type: 'split' as const,
          direction: 'horizontal' as const,
          first: { type: 'leaf' as const, leafId: shell },
          second: { type: 'leaf' as const, leafId: worker }
        },
        activeLeafId: shell,
        expandedLeafId: null,
        ptyIdsByLeafId: { [shell]: 'shell' }
      }
    },
    agentStatusByPaneKey: new AcceptedAgentStatuses(),
    runtimeAgentOrchestrationByPaneKey: { [paneKey]: task },
    remoteAgentOrchestrationByHost: {}
  }
  expect(workerCloseDecision(state, 'build')).toBe('keep')
  expect(workerCloseDecision(state, 'build', shell)).toBeNull()
  expect(workerCloseDecision(state, 'build', worker)).toBe('ask')
})

it('asks before stopping a new worker when the runtime settled its predecessor', () => {
  const settled = { ...task, dispatchId: 'old', dispatchStatus: 'completed' as const }
  const state = {
    terminalLayoutsByTabId: {
      build: { root: null, activeLeafId: worker, expandedLeafId: null }
    },
    runtimeAgentOrchestrationByPaneKey: { [paneKey]: settled },
    remoteAgentOrchestrationByHost: {},
    agentStatusByPaneKey: new AcceptedAgentStatuses().replace([
      [
        paneKey,
        {
          paneKey,
          state: 'working',
          prompt: '',
          updatedAt: 1,
          stateStartedAt: 1,
          stateHistory: [],
          orchestration: task
        }
      ]
    ])
  }
  expect(workerCloseDecision(state, 'build')).toBe('ask')
  settled.dispatchId = task.dispatchId
  expect(workerCloseDecision(state, 'build')).toBeNull()
})
