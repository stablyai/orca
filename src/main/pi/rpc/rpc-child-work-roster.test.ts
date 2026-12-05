import { describe, expect, it } from 'vitest'
import type { JsonlRpcRecord } from '../../jsonl-rpc/peer'
import { JsonlRpcTimelineLane } from '../../jsonl-rpc/timeline-lane'
import { createAgentStatusStore } from '../../../shared/agent-status/store/agent-status-store'
import { createAgentChildWorkAdmission } from '../../../shared/agent-status/child-work/agent-status-child-work-admission'
import { reconcileAgentChildWorkEvidence } from '../../../shared/agent-status/child-work/agent-status-child-work-reconciliation'
import { makeStructuredAgentStatusSubject } from '../../../shared/agent-status/contracts/agent-status-subject'
import { agentChildWorkLiveness } from '../../../shared/agent-status/child-work/agent-status-child-work-liveness'
import {
  foldAgentLeadStatus,
  heldTurnCountsAsFinished
} from '../../../shared/agent-status/lifecycle/agent-lead-status-fold'
import { projectAgentChildWorkViews } from '../../../shared/agent-status/child-work/agent-status-child-work-view'
import { structuredRunningChildWork } from '../../../shared/agent-status/child-work/agent-child-work-listing'
import type { AgentChildWorkEvidence } from '../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import { StructuredAgentSessionOpenChildWork } from '../../native-chat/agent-session-wire/observations/structured-agent-session-open-child-work'
import { structuredAgentSessionChildHasOpenWork } from '../../native-chat/agent-session-wire/termination/structured-agent-session-idle-sweep'
import { PiRpcDialogCallbacks } from './rpc-dialog-callbacks'

function statusFrame(statusKey: string, statusText?: unknown): JsonlRpcRecord {
  return {
    type: 'extension_ui_request',
    method: 'setStatus',
    statusKey,
    ...(statusText !== undefined ? { statusText } : {})
  }
}

function createHarness() {
  const sessionId = 'pi-session-1'
  const parent = makeStructuredAgentStatusSubject(
    { executionHostId: 'local', wslDistro: null, workspaceId: '/repo', workspaceKind: 'folder' },
    sessionId
  )
  const store = createAgentStatusStore({ epoch: 'pi-roster-test', mode: 'authority' })
  store.applyMutation({ parent: { subject: parent } })
  let nextId = 0
  const admission = createAgentChildWorkAdmission(store, {
    mintChildWorkId: () => `child-${++nextId}`
  })
  const openChildWork = new StructuredAgentSessionOpenChildWork()
  const delivered: AgentChildWorkEvidence[][] = []
  const lane = new JsonlRpcTimelineLane({
    sink: { tryAppendTransition: () => ({ accepted: true }) },
    sessionId,
    agent: 'pi',
    generation: 'gen-1',
    namespace: sessionId,
    pauseReading: () => {},
    resumeReading: () => {},
    onInputAccepted: () => {},
    onFailed: () => {}
  })
  const dialogs = new PiRpcDialogCallbacks(
    lane,
    async () => {},
    () => {},
    null,
    (evidence) => {
      delivered.push(evidence)
      openChildWork.observe(sessionId, evidence)
      reconcileAgentChildWorkEvidence({ store, admission, parent, evidence, provider: 'pi' })
    }
  )
  const runningViews = () => {
    const children = store.getChildren(parent)
    return structuredRunningChildWork(
      projectAgentChildWorkViews(
        children,
        children.flatMap((child) => store.getAliasesForChild(child.childWorkId))
      )
    )
  }
  const leadFold = () =>
    foldAgentLeadStatus({
      leadState: 'done',
      childWorkLiveness: agentChildWorkLiveness(runningViews())
    })
  const idleSweepBlocked = () =>
    structuredAgentSessionChildHasOpenWork(
      {
        childWorkOpen: () => openChildWork.hasOpen(sessionId),
        hasOpenDispatch: () => false,
        providerHoldsDispatch: () => false
      },
      null
    )
  return {
    sessionId,
    parent,
    store,
    openChildWork,
    delivered,
    dialogs,
    runningViews,
    leadFold,
    idleSweepBlocked
  }
}

describe('PiRpcDialogCallbacks background command roster', () => {
  it('tracks orca-background-commands as Monitoring command work that blocks idle stop until removed', () => {
    const h = createHarness()

    h.dialogs.receive(
      statusFrame(
        'orca-background-commands',
        JSON.stringify({
          commands: [
            {
              id: 'proc_1',
              state: 'working',
              startedAt: 1_795_473_289_463,
              description: 'pnpm dev'
            }
          ]
        })
      )
    )

    expect(h.delivered).toHaveLength(1)
    expect(h.delivered[0]).toMatchObject([
      {
        type: 'live',
        child: {
          handle: { idKind: 'task_id', id: 'command:proc_1' },
          kind: 'command',
          residency: 'background',
          state: 'working',
          description: 'pnpm dev',
          stoppable: false
        }
      }
    ])
    expect(h.idleSweepBlocked()).toBe(true)
    expect(h.leadFold()).toEqual({ stateName: 'working', workingMode: 'monitoring' })
    expect(heldTurnCountsAsFinished(h.leadFold(), 'success', false)).toBe(true)
    expect(h.runningViews()).toMatchObject([
      { providerId: 'command:proc_1', kind: 'command', state: 'working', description: 'pnpm dev' }
    ])

    h.dialogs.receive(statusFrame('orca-background-commands', JSON.stringify({ commands: [] })))

    expect(h.delivered[1]).toMatchObject([
      { type: 'ended', handle: { idKind: 'task_id', id: 'command:proc_1' }, outcome: 'unknown' }
    ])
    expect(h.idleSweepBlocked()).toBe(false)
    expect(h.leadFold()).toEqual({ stateName: 'done' })
    expect(h.runningViews()).toEqual([])
  })

  it('ends live commands when Pi clears the status line or exits, emitting session-ended once', () => {
    const h = createHarness()

    h.dialogs.receive(
      statusFrame(
        'orca-background-commands',
        JSON.stringify({ commands: [{ id: 'proc_1', state: 'working' }] })
      )
    )
    expect(h.idleSweepBlocked()).toBe(true)

    h.dialogs.receive(statusFrame('orca-background-commands'))
    expect(h.idleSweepBlocked()).toBe(false)
    expect(h.delivered[1]).toMatchObject([
      { type: 'ended', handle: { idKind: 'task_id', id: 'command:proc_1' }, outcome: 'unknown' }
    ])

    // Reusing the same command id after it ended must resume Monitoring rather than be dropped as stale.
    h.dialogs.receive(
      statusFrame(
        'orca-background-commands',
        JSON.stringify({ commands: [{ id: 'proc_1', state: 'working', description: 'restarted' }] })
      )
    )
    h.dialogs.receive(
      statusFrame(
        'orca-subagents',
        JSON.stringify({ subagents: [{ id: 'sub_1', state: 'working' }] })
      )
    )
    expect(h.idleSweepBlocked()).toBe(true)
    expect(h.runningViews()).toHaveLength(2)

    const beforeClose = h.delivered.length
    h.dialogs.close()
    expect(h.delivered.slice(beforeClose)).toMatchObject([[{ type: 'session-ended' }]])
    expect(h.idleSweepBlocked()).toBe(false)
    expect(h.leadFold()).toEqual({ stateName: 'done' })
  })

  it('isolates command: handles from orca-subagents and preserves live commands on malformed or oversized payloads', () => {
    const h = createHarness()

    h.dialogs.receive(
      statusFrame(
        'orca-subagents',
        JSON.stringify({
          subagents: [{ id: 'command:proc_1', state: 'working' }],
          ended: { 'command:proc_2': 'completed' }
        })
      )
    )
    expect(h.delivered).toEqual([])

    h.dialogs.receive(
      statusFrame(
        'orca-background-commands',
        JSON.stringify({ commands: [{ id: 'proc_1', state: 'working' }] })
      )
    )
    const countAfterStart = h.delivered.length

    for (const bad of [
      '{not json',
      'null',
      '[]',
      '123',
      JSON.stringify({ commands: 'not-an-array' }),
      42,
      'x'.repeat(256 * 1024 + 1)
    ]) {
      h.dialogs.receive(statusFrame('orca-background-commands', bad))
    }
    expect(h.delivered).toHaveLength(countAfterStart)
    expect(h.idleSweepBlocked()).toBe(true)

    // Control characters in ids are rejected before entering open child work; list size is bounded.
    const many = [
      { id: 'bad\nid', state: 'working' },
      ...Array.from({ length: 300 }, (_, index) => ({
        id: `p_${index}`,
        state: 'working'
      }))
    ]
    h.dialogs.receive(statusFrame('orca-background-commands', JSON.stringify({ commands: many })))
    expect(h.runningViews()).toHaveLength(256)
    expect(h.openChildWork.handles(h.sessionId)).toBeDefined()
    expect([...(h.openChildWork.handles(h.sessionId) ?? [])]).not.toContain('command:bad\nid')
  })
})
