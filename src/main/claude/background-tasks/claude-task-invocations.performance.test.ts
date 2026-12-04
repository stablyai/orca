import { describe, expect, it, vi } from 'vitest'
import { ClaudeTaskInvocations } from './claude-task-invocations'
import { ClaudeChildWorkDecoder } from '../child-work/claude-child-work-decoder'
import {
  ClaudeJournaledSubagents,
  type ClaudeJournalSnapshot
} from '../subagents/claude-subagent-journaled-identities'
import { ClaudeSubagentIdentities } from '../subagents/claude-subagent-identities'
import { ClaudeToolOriginRegistry } from '../subagents/claude-tool-origin-registry'
import { claudeChildToolQueries } from '../subagents/claude-child-tool-queries'

function measureRetainedRetiredTasks(totalTasks: number): number {
  const invocations = new ClaudeTaskInvocations()
  const completedCount = Math.floor(totalTasks / 2)
  for (let i = 0; i < totalTasks; i++) {
    const id = `task-${i}`
    const run = `run-${i}`
    if (i < completedCount) {
      invocations.observe({
        type: 'system',
        subtype: 'task_started',
        task_id: id,
        tool_use_id: run,
        task_type: 'local_bash',
        status: 'running'
      })
      invocations.observe({
        type: 'system',
        subtype: 'task_notification',
        task_id: id,
        tool_use_id: run,
        status: 'completed'
      })
    } else {
      invocations.observe({
        type: 'system',
        subtype: 'task_started',
        task_id: id,
        tool_use_id: run,
        task_type: 'local_bash',
        ambient: true
      })
    }
  }
  let retained = 0
  for (let i = 0; i < totalTasks; i++) {
    if (invocations.get(`task-${i}`) !== undefined) {
      retained += 1
    }
  }
  return retained
}

function measureRetainedAliases(totalRuns: number): { retained: number; currentPresent: boolean } {
  const invocations = new ClaudeTaskInvocations()
  for (let i = 0; i < totalRuns; i++) {
    const run = `run-${i}`
    invocations.observe({
      type: 'system',
      subtype: 'task_started',
      task_id: 'restarted-task',
      tool_use_id: run,
      task_type: 'local_agent',
      status: 'running'
    })
    invocations.observe({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'restarted-task',
      tool_use_id: run,
      status: 'completed'
    })
  }
  let retained = 0
  for (let i = 0; i < totalRuns; i++) {
    if (invocations.get('restarted-task', `run-${i}`) !== undefined) {
      retained += 1
    }
  }
  return {
    retained,
    currentPresent: invocations.get('restarted-task', `run-${totalRuns - 1}`) !== undefined
  }
}

describe('ClaudeTaskInvocations capacity bounds', () => {
  // Guards #39958 / STA-14612: retired completed and excluded tasks must stay bounded at 512 across N and 10N.
  it('bounds retired tasks to 512 at N=600 and 10N=6000', () => {
    expect(measureRetainedRetiredTasks(600)).toBe(512)
    expect(measureRetainedRetiredTasks(6_000)).toBe(512)
  })

  // Guards #39958 / STA-14612: per-task alias maps must stay bounded at 32 across N and 10N runs.
  it('bounds per-task aliases to 32 at N=64 and 10N=640', () => {
    expect(measureRetainedAliases(64)).toEqual({ retained: 32, currentPresent: true })
    expect(measureRetainedAliases(640)).toEqual({ retained: 32, currentPresent: true })
  })

  // Guards #39958 / STA-14612: replaying evicted historical run starts must create 0 false live rows at N=100 and 10N=1000 tasks.
  it('rejects evicted historical run starts across N=100 and 10N=1000 tasks', () => {
    const measureFalseLiveRows = (taskCount: number): number => {
      const decoder = new ClaudeChildWorkDecoder(new ClaudeTaskInvocations())
      for (let t = 0; t < taskCount; t++) {
        const taskId = `agent-${t}`
        for (let i = 0; i < 64; i++) {
          const run = `r-${t}-${i}`
          decoder.observe({
            type: 'system',
            subtype: 'task_started',
            task_id: taskId,
            tool_use_id: run,
            task_type: 'local_agent',
            status: 'running'
          })
          decoder.observe({
            type: 'system',
            subtype: 'task_notification',
            task_id: taskId,
            tool_use_id: run,
            status: 'completed'
          })
        }
        decoder.observe({
          type: 'system',
          subtype: 'task_started',
          task_id: taskId,
          tool_use_id: `r-${t}-0`,
          task_type: 'local_agent',
          status: 'running'
        })
        decoder.drain(t)
      }
      return decoder.live.size
    }

    expect(measureFalseLiveRows(100)).toBe(0)
    expect(measureFalseLiveRows(1_000)).toBe(0)
  })

  // Guards #39958 / STA-14612: evicted-owner saved parent fallback must be O(1) across N=64 and 10N=640 saved runs.
  it('resolves evicted owner saved parent in O(1) across N=64 and 10N=640 saved runs', () => {
    const measureFallbackParentScans = (savedRuns: number) => {
      const snapshot: ClaudeJournalSnapshot = {
        canonicalByToolUse: [['owner-run', 'owner']],
        attemptByAgent: [['owner', savedRuns]],
        parents: [
          [
            'owner',
            Array.from({ length: savedRuns }, (_, i) => [
              `owner-run-${i}`,
              { agentId: 'owner', producerKind: 'agent', parentAgentId: 'ancestor' }
            ])
          ]
        ],
        backgrounds: [],
        subagents: ['owner'],
        backgroundSubagents: [],
        threadGoal: { goal: null, row: null }
      }
      const saved = new ClaudeJournaledSubagents(() => snapshot)
      const invocations = new ClaudeTaskInvocations(saved)
      const subagents = new ClaudeSubagentIdentities({
        taskInvocations: invocations,
        journaled: saved
      })
      const toolOrigins = new ClaudeToolOriginRegistry()
      const queries = claudeChildToolQueries({
        tools: new Map(),
        toolOrigins,
        linkage: subagents.linkage
      })
      const decoder = new ClaudeChildWorkDecoder(invocations)
      const send = (message: Record<string, unknown>) => {
        decoder.observe(message, queries.childToolOwner)
        subagents.observeFrame(message)
        decoder.drain(1)
      }

      send({
        type: 'system',
        subtype: 'task_started',
        task_id: 'owner',
        tool_use_id: 'owner-run',
        task_type: 'local_agent',
        parent_task_id: 'ancestor',
        status: 'running'
      })
      send({
        type: 'system',
        subtype: 'task_notification',
        task_id: 'owner',
        tool_use_id: 'owner-run',
        status: 'completed'
      })
      toolOrigins.recordChildOwned('child-run', 'owner-run')
      send({
        type: 'system',
        subtype: 'task_started',
        task_id: 'child',
        tool_use_id: 'child-run',
        task_type: 'local_bash',
        parent_task_id: 'owner',
        is_backgrounded: true,
        status: 'running'
      })
      for (let i = 0; i < 600; i++) {
        send({
          type: 'system',
          subtype: 'task_started',
          task_id: `ambient-${i}`,
          tool_use_id: `ambient-run-${i}`,
          task_type: 'local_bash',
          ambient: true
        })
      }

      const ownerEvicted = invocations.get('owner') === undefined
      const origValues = Map.prototype.values
      let savedParentVisits = 0
      const valuesSpy = vi.spyOn(Map.prototype, 'values').mockImplementation(function (
        this: Map<unknown, unknown>
      ) {
        const iter = origValues.call(this)
        if (this.size !== savedRuns) {
          return iter
        }
        return (function* (): MapIterator<unknown> {
          for (const value of iter) {
            savedParentVisits += 1
            yield value
          }
          return undefined
        })()
      })
      try {
        for (let i = 0; i < 10; i++) {
          send({
            type: 'system',
            subtype: 'task_notification',
            task_id: `probe-${i}`,
            tool_use_id: `probe-run-${i}`,
            status: 'completed'
          })
        }
        return {
          ownerEvicted,
          liveChildren: decoder.live.size,
          resolvedParent: invocations.parentOf('owner'),
          savedParentVisits
        }
      } finally {
        valuesSpy.mockRestore()
      }
    }

    expect(measureFallbackParentScans(64)).toEqual({
      ownerEvicted: true,
      liveChildren: 1,
      resolvedParent: 'ancestor',
      savedParentVisits: 0
    })
    expect(measureFallbackParentScans(640)).toEqual({
      ownerEvicted: true,
      liveChildren: 1,
      resolvedParent: 'ancestor',
      savedParentVisits: 0
    })
  })
})
