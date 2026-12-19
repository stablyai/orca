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
import {
  PI_CHILD_WORK_ROSTER_MAX_BYTES,
  PI_CHILD_WORK_ROSTER_MAX_ENTRIES
} from '../managed-extensions/agent-status/agent-status-subagent-roster-source'
import { createAgentStatusExtensionHarness } from '../managed-extensions/agent-status/agent-status-extension-test-harness'
import { PiRpcDialogCallbacks } from './rpc-dialog-callbacks'
import { PiPromptSuggestions } from './rpc-prompt-suggestion'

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
    },
    new PiPromptSuggestions(undefined, undefined)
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

  it('bounds native-chat subagent roster snapshots to host byte and row caps across extreme fanout and drain', async () => {
    const h = createHarness()
    const extension = createAgentStatusExtensionHarness({
      kind: 'pi',
      env: { ORCA_STRUCTURED_SESSION: '1' }
    })
    const frameBytes: number[] = []
    await extension.callHook(
      'session_start',
      {},
      {
        hasUI: true,
        ui: {
          setStatus: (key, text) => {
            if (text !== undefined) {
              frameBytes.push(Buffer.byteLength(text, 'utf8'))
            }
            h.dialogs.receive(statusFrame(key, text))
          }
        }
      }
    )

    // 1,000 subagents with 160-char descriptions exceed 256 KiB if emitted uncapped.
    const description = 'd'.repeat(160)
    for (let index = 0; index < 1000; index += 1) {
      extension.emitPiEvent('subagent:async-started', {
        runId: `sub_${String(index).padStart(4, '0')}`,
        agent: 'worker',
        description
      })
    }
    await Promise.resolve()

    expect(frameBytes.length).toBeGreaterThan(0)
    expect(Math.max(...frameBytes)).toBeLessThanOrEqual(PI_CHILD_WORK_ROSTER_MAX_BYTES)
    expect(h.idleSweepBlocked()).toBe(true)
    expect(h.runningViews()).toHaveLength(PI_CHILD_WORK_ROSTER_MAX_ENTRIES)

    // Settling the published window promotes queued live children without losing liveness.
    for (let index = 0; index < PI_CHILD_WORK_ROSTER_MAX_ENTRIES; index += 1) {
      extension.emitPiEvent('subagent:async-complete', {
        runId: `sub_${String(index).padStart(4, '0')}`,
        success: true
      })
    }
    await Promise.resolve()

    expect(Math.max(...frameBytes)).toBeLessThanOrEqual(PI_CHILD_WORK_ROSTER_MAX_BYTES)
    expect(h.idleSweepBlocked()).toBe(true)
    expect(h.runningViews()).toHaveLength(PI_CHILD_WORK_ROSTER_MAX_ENTRIES)
    expect(h.runningViews()[0]?.providerId).toBe('sub_0256')
    const settledFirst = h.store
      .getChildren(h.parent)
      .find((child) =>
        h.store.getAliasesForChild(child.childWorkId).some((alias) => alias.alias === 'sub_0000')
      )
    expect(settledFirst?.outcome).toBe('succeeded')

    // Settling the remaining 744 children clears liveness within the frame cap.
    for (let index = PI_CHILD_WORK_ROSTER_MAX_ENTRIES; index < 1000; index += 1) {
      extension.emitPiEvent('subagent:async-complete', {
        runId: `sub_${String(index).padStart(4, '0')}`,
        success: true
      })
    }
    await Promise.resolve()

    expect(Math.max(...frameBytes)).toBeLessThanOrEqual(PI_CHILD_WORK_ROSTER_MAX_BYTES)
    expect(h.idleSweepBlocked()).toBe(false)
    expect(h.runningViews()).toEqual([])

    // Pathological JSON-escaped rows (~1.3 KiB each) still fit under 256 KiB and drain cleanly.
    const heavyDescription = '\u0001'.repeat(160)
    const heavyAgent = '\u0002'.repeat(40)
    for (let index = 0; index < 300; index += 1) {
      extension.emitPiEvent('subagent:async-started', {
        runId: `heavy_${String(index).padStart(3, '0')}`,
        agent: heavyAgent,
        description: heavyDescription
      })
    }
    await Promise.resolve()

    expect(Math.max(...frameBytes)).toBeLessThanOrEqual(PI_CHILD_WORK_ROSTER_MAX_BYTES)
    expect(h.idleSweepBlocked()).toBe(true)
    expect(h.runningViews().length).toBeGreaterThan(0)
    expect(h.runningViews().length).toBeLessThan(PI_CHILD_WORK_ROSTER_MAX_ENTRIES)

    for (let index = 0; index < 300; index += 1) {
      extension.emitPiEvent('subagent:async-complete', {
        runId: `heavy_${String(index).padStart(3, '0')}`,
        success: true
      })
    }
    await Promise.resolve()

    // Host-invalid ids (>64 chars, control chars, command: prefix) must not consume window slots.
    for (let index = 0; index < 300; index += 1) {
      extension.emitPiEvent('subagent:async-started', {
        runId:
          index % 3 === 0
            ? `command:bad_${index}`
            : index % 3 === 1
              ? `ctrl\n_${index}`
              : `long_${'x'.repeat(65)}_${index}`,
        agent: 'worker'
      })
    }
    extension.emitPiEvent('subagent:async-started', {
      runId: 'valid_after_invalid',
      agent: 'worker'
    })
    await Promise.resolve()

    expect(Math.max(...frameBytes)).toBeLessThanOrEqual(PI_CHILD_WORK_ROSTER_MAX_BYTES)
    expect(h.idleSweepBlocked()).toBe(true)
    expect(h.runningViews().map((view) => view.providerId)).toEqual(['valid_after_invalid'])

    extension.emitPiEvent('subagent:async-complete', {
      runId: 'valid_after_invalid',
      success: true
    })
    await Promise.resolve()
    expect(h.idleSweepBlocked()).toBe(false)
    expect(h.runningViews()).toEqual([])
  })
})
